#!/usr/bin/env node
/**
 * `npm run verify`: every gate, in order, stopping at the first failure.
 * `npm run verify -- --fast` (or `npm run verify:fast`): the type gate, the
 * generated-file and architecture checks, and the tests related to files
 * changed since HEAD — the loop to run while iterating.
 * `node scripts/verify.mjs --push -- <files>`: what the pre-push hook
 * (`.githooks/pre-push` -> scripts/pre-push.mjs) runs: the fast gate plus
 * svelte-check, with the related tests taken from the files in the commits
 * being pushed rather than the working tree. Under 20 s.
 *
 * `npm run verify -- --perf`: only the timing tests (tests/performance, the
 * vitest `perf` project, off in every other run); the pre-release run, on a
 * quiet machine.
 *
 * Full: built CLI current -> packages build -> types (src + tests, server) -> package types ->
 * node reference -> svelte-check -> vitest -> package tests -> packed imports
 * (scripts/check-pack.mjs, on the current dist/) -> Studio bundle
 * budget. Prints each step's time and the load average, since timings on a
 * shared machine mean little without it.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { staleDistMessage } from './package-freshness.mjs';
import { narrowRelated } from './related-tests.mjs';

const root = path.resolve(import.meta.dirname, '..');
const push = process.argv.includes('--push');
/** `--perf`: only the timing tests (tests/performance, the `perf` project): the pre-release run. */
const perf = process.argv.includes('--perf');
const fast = push || process.argv.includes('--fast');
/** Files named after `--` (the pre-push hook passes the pushed commits' files). */
const givenFiles = process.argv.includes('--') ? process.argv.slice(process.argv.indexOf('--') + 1) : null;
const node = process.execPath;
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const bin = (...parts) => path.join(root, 'node_modules', ...parts);
/**
 * The plain-tsc gates run on TypeScript 7 (the `typescript7` alias; Marcus,
 * round 1 decision 5, built 2026-11-07): src + tests 3.0 -> 0.4 s with the
 * same errors per file. The `typescript` dependency stays on 6 — the CLI and
 * server compile project nodes through its JS API, and svelte-check uses it.
 */
const tsc = bin('typescript7', 'bin', 'tsc');
const vitest = bin('vitest', 'vitest.mjs');

const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', ...options });
  if (result.status !== 0) throw new Error(`${path.basename(command)} ${args.join(' ')} exited ${result.status ?? result.signal}`);
};

/**
 * Type errors in tests/ that predate this gate (2026-11-06), per file. A file
 * may lose errors, never gain them; anything not listed must be clean, and
 * src/ has none. Fix tests, then lower or delete their line.
 */
const KNOWN_TEST_TYPE_ERRORS = {
  'server/src/runtime/shell.ts': 1,
  'tests/agent-console.test.ts': 3,
  'tests/atomic-build.test.ts': 1,
  'tests/bundle-ports.test.ts': 3,
  'tests/camera.test.ts': 1,
  'tests/cli-project-runtime.test.ts': 2,
  'tests/cli-render.test.ts': 1,
  'tests/components/agent-draft.test.ts': 1,
  'tests/components/agent-panel-draft.test.ts': 2,
  'tests/components/inspector-multi-select.test.ts': 2,
  'tests/components/parameter-drag-source.test.ts': 1,
  'tests/components/value-scrub.test.ts': 6,
  'tests/cook-overlap.test.ts': 3,
  'tests/cook-scheduler.test.ts': 1,
  'tests/core-nodes.test.ts': 1,
  'tests/definition-node-studio.test.ts': 21,
  'tests/e2e/cli-render.e2e.test.ts': 2,
  'tests/editor-export.test.ts': 1,
  'tests/expression-math-functions.test.ts': 1,
  'tests/expression-time-variables.test.ts': 2,
  'tests/expressions.test.ts': 6,
  'tests/frame-range.test.ts': 2,
  'tests/geo-render.test.ts': 2,
  'tests/graph.test.ts': 1,
  'tests/node-execution.test.ts': 3,
  'tests/node-io.test.ts': 14,
  'tests/panel-param-writes.test.ts': 1,
  'tests/parameter-promotion.test.ts': 3,
  'tests/runtime-inputs-lookups.test.ts': 2,
  'tests/player-app.test.ts': 6,
  'tests/player-assets.test.ts': 1,
  'tests/pop-cache.test.ts': 4,
  'tests/runtime-gpu-host.test.ts': 1,
  'tests/serialization.test.ts': 3,
  'tests/server-shell.test.ts': 1,
  'tests/settings-store-migration.test.ts': 1,
};

function typecheckSourceAndTests() {
  const result = spawnSync(node, [tsc, '-p', 'tsconfig.tests.json', '--pretty', 'false'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const lines = `${result.stdout}${result.stderr}`.split('\n').filter((line) => line.includes(': error TS'));
  const byFile = {};
  for (const line of lines) {
    const file = line.slice(0, line.indexOf('('));
    (byFile[file] ??= []).push(line);
  }
  const failures = Object.entries(byFile).filter(([file, errors]) => errors.length > (KNOWN_TEST_TYPE_ERRORS[file] ?? 0));
  for (const [file, errors] of failures) {
    console.error(`${file}: ${errors.length} type errors (allowed ${KNOWN_TEST_TYPE_ERRORS[file] ?? 0})`);
    for (const error of errors) console.error(`  ${error}`);
  }
  const improved = Object.entries(KNOWN_TEST_TYPE_ERRORS).filter(([file, allowed]) => (byFile[file]?.length ?? 0) < allowed);
  for (const [file, allowed] of improved) console.log(`[verify] ${file}: ${byFile[file]?.length ?? 0} type errors, allowed ${allowed}; lower its line in scripts/verify.mjs`);
  if (result.status !== 0 && !lines.length) throw new Error(`tsc failed without type errors:\n${result.stdout}${result.stderr}`);
  if (failures.length) throw new Error('new type errors (above)');
}

function changedFiles() {
  if (givenFiles) return givenFiles.filter((file) => /\.(ts|svelte|mjs)$/.test(file) && fs.existsSync(path.join(root, file)));
  try {
    const listed = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: root, encoding: 'utf8' });
    return listed.split('\n').map((line) => line.slice(3).split(' -> ').pop()?.trim()).filter((file) => file && /\.(ts|svelte|mjs)$/.test(file) && fs.existsSync(path.join(root, file)));
  } catch {
    return [];
  }
}

/** Tests per vitest project, from a JSON report, by the same globs vitest.config.ts uses. */
function printTestCounts(report) {
  try {
    const { testResults } = JSON.parse(fs.readFileSync(report, 'utf8'));
    const counts = {};
    for (const file of testResults) {
      const relative = path.relative(root, file.name).split(path.sep).join('/');
      const project = /^tests\/performance\//.test(relative) ? 'perf'
        : /^tests\/e2e\//.test(relative) ? 'e2e'
        : /^tests\/(components|workflows)\//.test(relative) ? 'studio'
        : 'node';
      counts[project] = (counts[project] ?? 0) + file.assertionResults.length;
    }
    console.log(`[verify] tests per project: ${Object.entries(counts).map(([project, count]) => `${project} ${count}`).join(', ')}`);
    fs.rmSync(report, { force: true });
  } catch {
    // No report (the run failed to start): the failure is already printed.
  }
}

const svelteCheckArgs =[bin('svelte-check', 'bin', 'svelte-check'), '--tsconfig', './tsconfig.json', '--threshold', 'error', '--output', 'human'];
/** Push mode's background svelte-check: resolves to { status, output }. */
let svelteCheck = null;

const packagesBuilt = ['contracts', 'runtime', 'kit'].every((name) => fs.existsSync(path.join(root, 'packages', name, 'dist')));

const steps = [
  {
    // The player, editor-export and share tests bundle against dist/contracts
    // and dist/runtime, which verify reads and never writes. A stale copy
    // failed 17 of them 44 s in, naming a missing export (2026-12-28), so this
    // comes first. It compares with the sources: packages/*/dist is always
    // newer once the next step has built it. `--fast` only warns, so a runtime
    // edit does not need a build each time round the loop.
    name: 'built CLI current',
    run: () => {
      if (!fs.existsSync(path.join(root, 'dist', 'contracts', 'index.js'))) throw new Error('dist/ has no package build: run `npm run build:cli` once in this checkout');
      if (!fs.existsSync(path.join(root, 'dist', 'kit', 'paper.js'))) throw new Error('dist/kit/paper.js is missing: the sketch kit ships inside @field/cascade; run `npm run build:cli -- --force` once');
      const stale = staleDistMessage(root);
      if (stale && (push || !fast)) throw new Error(stale);
      if (stale) console.warn(`[verify] ${stale} (tests that bundle dist/ may fail)`);
    },
  },
  // tsc, the package tests and every alias import read packages/*/dist.
  { name: 'packages build', run: () => run(npm, ['run', '--silent', 'build:workspaces']), skip: fast && packagesBuilt },
  { name: 'types: src + tests', run: typecheckSourceAndTests },
  { name: 'types: server', run: () => run(node, [tsc, '-p', 'server/tsconfig.json', '--noEmit']) },
  {
    // `npm run check:packages` on tsc 7; the packages build step above has
    // already built contracts, which the runtime check reads.
    name: 'types: packages',
    skip: fast,
    run: () => {
      run(node, [tsc, '-p', 'packages/contracts/tsconfig.json', '--noEmit']);
      run(node, [tsc, '-p', 'packages/contracts/tsconfig.test.json']);
      run(node, [tsc, '-p', 'packages/runtime/tsconfig.json', '--noEmit']);
    },
  },
  { name: 'node reference current', run: () => run(node, ['--import', 'tsx', 'scripts/build-node-reference.mjs', '--check']) },
  { name: 'svelte-check', run: () => run(node, svelteCheckArgs), skip: fast },
  {
    // Push mode starts svelte-check beside the tests (they share nothing) and
    // waits for it in the last step (a Graph.ts push: 20.9 s at load 24
    // serial, 13.8 s at load 51 alongside).
    name: 'svelte-check (started)',
    skip: !push,
    run: () => {
      svelteCheck = new Promise((resolve) => {
        let output = '';
        const child = spawn(node, svelteCheckArgs, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
        child.stdout.on('data', (chunk) => { output += chunk; });
        child.stderr.on('data', (chunk) => { output += chunk; });
        child.on('close', (status) => resolve({ status, output }));
      });
    },
  },
  { name: 'architecture', run: () => run(node, [vitest, 'run', 'tests/architecture-']), skip: !fast },
  {
    name: 'related tests',
    skip: !fast,
    run: () => {
      const files = changedFiles();
      if (!files.length) return console.log(`[verify] no code changed ${givenFiles ? 'in the pushed commits' : 'since HEAD'}`);
      // Nothing Studio-side changed: the `node` project only (vitest.config.ts),
      // so the Svelte plugin is never set up.
      const studio = files.some((file) => /\.svelte(\.ts)?$|^src\/(editor|App)|^tests\/(components|workflows)\//.test(file));
      // The `e2e` project (real CLI renders) only when the CLI or an e2e test
      // changed; vitest.config.ts applies the same rule when no project is named.
      const cli = files.some((file) => /^(src\/cli|tests\/e2e)\//.test(file));
      // A leaf runtime builtin is reached by every test through the registry
      // barrels; scripts/related-tests.mjs picks the tests that import it or
      // name its node types instead (look.ts: 78 test files -> 9, 2026-12-16).
      // For the runtime's own files it leaves out Studio tests that would only
      // run them in a loop and have none. Anything it is unsure of stays with
      // `vitest related`.
      const narrowed = narrowRelated(root, files);
      for (const note of narrowed.notes) console.log(`[verify] ${note}`);
      // The same projects as below: a studio test only when studio code
      // changed, an e2e test only when the CLI did.
      const tests = narrowed.tests.filter((test) => (studio || !/^tests\/(components|workflows)\//.test(test)) && (cli || !/^tests\/e2e\//.test(test)));
      if (narrowed.related.length < files.length) console.log(`[verify] ${files.length - narrowed.related.length} runtime file(s): ${tests.length} test file(s) picked by scripts/related-tests.mjs`);
      const targets = [...narrowed.related, ...tests];
      if (!targets.length) return console.log('[verify] no tests reach the changed runtime files');
      // The timing tests (tests/performance) are the `perf` project, which only
      // `verify --perf` runs: they fail when another session loads the machine
      // (a Graph.ts push failed one at load 52, 2026-11-09).
      // `vitest related` first walks the imports of every test file (4 to 5 s of a
      // runtime push, 2026-12-28). When every target is a test file there is
      // nothing to look up: nothing imports a test, so it is its own answer.
      const command = targets.every((file) => /\.test\.(ts|mjs)$/.test(file)) ? ['run'] : ['related', '--run'];
      run(node, [vitest, ...command, '--passWithNoTests', ...(studio ? [] : ['--project', 'node', ...(cli ? ['--project', 'e2e'] : [])]), ...targets]);
    },
  },
  {
    // The `node`, `studio` and `e2e` projects; the timing tests are the `perf`
    // project, which only `--perf` runs (vitest.config.ts). A JSON report beside
    // the normal output gives the count per project.
    name: 'vitest',
    skip: fast || perf,
    run: () => {
      const report = path.join(os.tmpdir(), `cascade-verify-${process.pid}.json`);
      try {
        run(node, [vitest, 'run', '--reporter=default', '--reporter=json', `--outputFile.json=${report}`]);
      } finally {
        printTestCounts(report);
      }
    },
  },
  {
    name: 'vitest perf (timing tests)',
    skip: !perf,
    run: () => {
      const report = path.join(os.tmpdir(), `cascade-verify-perf-${process.pid}.json`);
      try {
        run(node, [vitest, 'run', '--project', 'perf', '--reporter=default', '--reporter=json', `--outputFile.json=${report}`], { env: { ...process.env, CASCADE_PERF: '1' } });
      } finally {
        printTestCounts(report);
      }
    },
  },
  {
    name: 'package tests',
    skip: fast,
    run: () => {
      for (const name of ['contracts', 'runtime', 'kit']) run(node, ['--test', 'test/*.test.mjs'], { cwd: path.join(root, 'packages', name) });
    },
  },
  // Every bare import in the packed tarball resolves from an install (0.26.4
  // shipped a CLI importing an unpublished workspace package). Reads dist/.
  { name: 'packed imports', run: () => run(node, ['scripts/check-pack.mjs']), skip: fast },
  { name: 'Studio bundle budget', run: () => run(node, ['scripts/bundle-budget.mjs']), skip: fast },
  {
    name: 'svelte-check (finished)',
    skip: !push,
    run: async () => {
      const { status, output } = await svelteCheck;
      process.stdout.write(output);
      if (status !== 0) throw new Error(`svelte-check exited ${status}`);
    },
  },
];

const load = () => os.loadavg().map((value) => value.toFixed(1)).join(' ');
const timings = [];
const started = Date.now();
let failed = null;
console.log(`[verify] ${push ? 'push' : fast ? 'fast' : 'full'}; load ${load()}`);
for (const step of steps) {
  if (step.skip || (perf && step.name !== 'vitest perf (timing tests)')) continue;
  const t0 = Date.now();
  console.log(`\n[verify] ${step.name}`);
  try {
    await step.run();
    timings.push([step.name, Date.now() - t0, 'ok']);
  } catch (error) {
    timings.push([step.name, Date.now() - t0, 'FAILED']);
    failed = { step: step.name, error };
    break;
  }
}
console.log('\n[verify] step                         seconds');
for (const [name, ms, status] of timings) console.log(`[verify] ${name.padEnd(28)} ${(ms / 1000).toFixed(1).padStart(6)}  ${status}`);
console.log(`[verify] total ${((Date.now() - started) / 1000).toFixed(1)} s; load ${load()}`);
if (failed) {
  console.error(`[verify] FAILED at ${failed.step}: ${failed.error instanceof Error ? failed.error.message : failed.error}`);
  process.exit(1);
}
