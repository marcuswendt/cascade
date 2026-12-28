/**
 * Narrows the pre-push gate's "related tests" for a leaf runtime builtin
 * (`packages/runtime/src/builtins/<library>/<file>.ts`).
 *
 * `vitest related` follows every import upwards. A builtin is reached by the
 * registry barrels (builtins/index.ts, builtins/<library>/index.ts), which
 * runtime.ts imports, so every test that builds a runtime counted as related
 * to every builtin: look.ts pulled in 78 of 262 test files (11.3 s) against
 * one test that is about it (Round 11, 2026-12-15).
 *
 * For a builtin leaf this module picks the tests itself, from four sources:
 *
 *   1. tests that import the file through a chain that does not pass through
 *      a registry barrel (its own test, a helper that imports it directly)
 *   2. tests that import a registry barrel directly: they list every builtin
 *      (catalog, docs and reference checks)
 *   3. tests whose text names one of the file's node types (`moduleId`) or
 *      one of its exports: the tests that cook such a node through the runtime
 *   4. tests that name a fixture file (a graph under tests/ or examples/) whose
 *      text names one of those node types
 *
 * It errs towards more tests. A builtin whose node types are not literal
 * strings, or a fixture no test names, is handed back to `vitest related`
 * unchanged.
 *
 * The rest of the runtime (`packages/runtime/src`, not builtins) has one false
 * path. Studio cooks its own graph and starts a runtime only to run a loop, in
 * `src/nodes/definition/loopRun.ts`, yet every test that imports Studio's
 * Graph reaches the runtime through that file: runtimeGraphCook.ts had 156
 * related test files, and 76 of them never ran it (coverage per test file,
 * 2026-12-28). So a test that reaches a runtime file only through loopRun.ts
 * counts when it, a helper it imports or a graph it names mentions a loop. On
 * that day's coverage this dropped no test that ran a function of any runtime
 * file. Every other file is left to `vitest related`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { listFiles } from './architecture.mjs';

const BUILTINS = /^packages\/runtime\/src\/builtins\/[^/]+\/(?!index\.ts$)[^/]+\.ts$/;
const BARREL = /^packages\/runtime\/src\/builtins\/(?:[^/]+\/)?index\.ts$/;
const TEST = /\.test\.ts$/;
const RUNTIME = /^packages\/runtime\/src\/(?!builtins\/).+\.ts$/;
/** Where Studio starts a runtime, only ever to run a loop. */
const LOOP_BRIDGE = 'src/nodes/definition/loopRun.ts';
/** A loop's node types and classes, or one of Studio's loop modules. */
const LOOP = /\b(?:Loop|ForEach|Feedback)|\b(?:open|studio)?[lL]oop(?:Run|Plan|Watch|Serve|Thread|Follow|Boxes|Passes|View|Shown|Graphs)/;
const LOOP_TYPE = /cascade\.(?:geo\.(?:Loop|ForEach)|core\.Feedback)/;
const GRAPH_DIRS = ['src', 'packages/contracts/src', 'packages/runtime/src', 'packages/kit/src', 'packages/canvas/src', 'server/src', 'scripts', 'tests'];
const FIXTURE_DIRS = ['tests', 'examples'];
const LOOP_FIXTURE_DIRS = [...FIXTURE_DIRS, 'doc/examples'];
const FIXTURE = /\.(cascade|json|ya?ml|txt|md)$/;

/** Whether `file` (repo-relative, POSIX) is a leaf builtin this module narrows. */
export const isBuiltinLeaf = (file) => BUILTINS.test(file);
/** Whether `file` is a runtime file outside the builtins, narrowed at Studio's loop bridge. */
export const isRuntimeCore = (file) => RUNTIME.test(file);

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const library = (file) => file.split('/')[4];

const IMPORT = /(?:^|[\s;])(?:import|export)\s+(type\s+)?(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|vi\.(?:mock|doMock|importActual)\(\s*['"]([^'"]+)['"]/g;
const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');

/**
 * file -> files it imports at run time, the edges `vitest related` follows:
 * relative, `@/` and `@cascade/canvas` imports (the aliases in
 * vitest.config.ts), dynamic imports and `vi.mock` targets. Type-only
 * imports are erased before vitest sees them, and `@cascade/*` resolves to a
 * package's built dist, so neither is an edge here either.
 */
function runtimeImports(read, files) {
  const known = new Set(files);
  const resolve = (from, spec) => {
    const base = spec.startsWith('.') ? path.posix.join(path.posix.dirname(from), spec)
      : spec.startsWith('@/') ? `src/${spec.slice(2)}`
      : spec.startsWith('@cascade/canvas/') ? `packages/canvas/src/${spec.slice('@cascade/canvas/'.length)}` : null;
    if (!base) return null;
    const stem = base.replace(/\.(js|mjs|ts)$/, '');
    for (const candidate of [base, `${stem}.ts`, `${stem}.svelte`, `${stem}.mjs`, `${stem}.js`, `${base}.ts`, `${base}.svelte`, `${stem}/index.ts`]) {
      if (known.has(candidate)) return candidate;
    }
    return null;
  };
  const graph = new Map();
  for (const file of files) {
    const targets = new Set();
    for (const match of stripComments(read(file)).matchAll(IMPORT)) {
      if (match[1]) continue;
      const target = resolve(file, match[2] ?? match[3] ?? match[4]);
      if (target && target !== file) targets.add(target);
    }
    graph.set(file, [...targets]);
  }
  return graph;
}

/** Value names a file exports (declarations and `export { … }` lists). */
function exportNames(source) {
  const names = [...source.matchAll(/^export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/gm)].map((match) => match[1]);
  for (const match of source.matchAll(/^export\s+\{([^}]*)\}/gm)) {
    for (const part of match[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (name && !name.startsWith('type ')) names.push(name);
    }
  }
  return names;
}

/**
 * The node types the builtin files in `chain` define: full module ids
 * (`cascade.core.Look`, a `replaces` alias) and, where an id is built at run
 * time, the library's whole namespace (`cascade.image.`) as a prefix. Ids
 * come from the files themselves (`moduleId: "…"`, `moduleId: geoModuleId("…")`)
 * and from the barrel lines that register them (`lazy("Blur", blurDefinition,
 * () => import("./kernelNodes.js"))`). Null when it cannot tell.
 */
function nodeTypes(read, chain, importers) {
  const types = new Set();
  const prefixes = new Set();
  const libraries = new Set();
  for (const file of chain) {
    if (!isBuiltinLeaf(file)) continue;
    const lib = library(file);
    const namespace = `cascade.${lib}.`;
    libraries.add(lib);
    const source = read(file);
    let named = 0;
    for (const match of source.matchAll(/moduleId:\s*['"]([^'"]+)['"]/g)) { types.add(match[1]); named++; }
    for (const match of source.matchAll(/moduleId:\s*[\w$]+\(\s*['"]([^'"]+)['"]\s*\)/g)) { types.add(namespace + match[1]); named++; }
    if ((source.match(/moduleId:/g) ?? []).length > named) prefixes.add(namespace);
    for (const match of source.matchAll(/replaces:\s*\[([^\]]*)\]/g)) {
      for (const alias of match[1].matchAll(/['"]([^'"]+)['"]/g)) types.add(alias[1]);
    }
    // The barrel lines that register this file's definitions or executors.
    const stem = path.posix.basename(file, '.ts');
    const exported = exportNames(source).map((name) => new RegExp(`(?<![\\w$])${escape(name)}(?![\\w$])`));
    for (const barrel of (importers.get(file) ?? []).filter((importer) => BARREL.test(importer))) {
      for (const line of read(barrel).split('\n')) {
        if (/^\s*(import|export\s*\*|export\s*\{|\}\s*from)\b/.test(line) || /^\s*[\w$]+,?\s*$/.test(line)) continue;
        if (!line.includes(`./${stem}.js`) && !exported.some((name) => name.test(line))) continue;
        const name = line.match(/['"]([A-Z][A-Za-z0-9]*)['"]/);
        const full = line.match(/moduleId:\s*['"]([^'"]+)['"]/);
        if (full) types.add(full[1]);
        else if (name) types.add(namespace + name[1]);
        else prefixes.add(namespace);
      }
    }
  }
  // The namespace convention (`cascade.<folder>.`) must hold for every library used.
  for (const lib of libraries) {
    const folder = `packages/runtime/src/builtins/${lib}`;
    const texts = listFiles([folder], /\.ts$/).map(read);
    if (!texts.some((text) => text.includes(`cascade.${lib}`))) return null;
  }
  if (!types.size && !prefixes.size) return null;
  return { types: [...types], prefixes: [...prefixes] };
}

/** Every file that reaches `file` by imports, not looking past `stop`. */
function reaching(importers, file, stop) {
  const seen = new Set([file]);
  const queue = [file];
  while (queue.length) {
    const next = queue.shift();
    if (next === stop) continue;
    for (const importer of importers.get(next) ?? []) {
      if (seen.has(importer)) continue;
      seen.add(importer);
      queue.push(importer);
    }
  }
  return seen;
}

/** Tests that mention a loop: themselves, in a helper they import, or in a graph either one names. */
function loopTests(read, graph, tests) {
  const fixtures = listFiles(LOOP_FIXTURE_DIRS, FIXTURE).filter((file) => LOOP_TYPE.test(read(file))).map((file) => path.posix.basename(file));
  return new Set(tests.filter((test) => {
    const files = new Set([test]);
    for (const file of files) for (const target of graph.get(file) ?? []) if (target.startsWith('tests/')) files.add(target);
    const text = [...files].map((file) => stripComments(read(file))).join('\n');
    return LOOP.test(text) || LOOP_TYPE.test(text) || fixtures.some((name) => text.includes(name));
  }));
}

/**
 * Split changed files into the ones `vitest related` should still take and
 * the test files picked for the builtin leaves and the runtime's own files.
 * Returns { related: string[], tests: string[], notes: string[] }.
 */
export function narrowRelated(root, files) {
  const leaves = files.filter(isBuiltinLeaf);
  const cores = files.filter(isRuntimeCore);
  const related = files.filter((file) => !isBuiltinLeaf(file) && !isRuntimeCore(file));
  if (!leaves.length && !cores.length) return { related, tests: [], notes: [] };

  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
  const graph = runtimeImports(read, listFiles(GRAPH_DIRS));
  const importers = new Map();
  for (const [file, targets] of graph) {
    for (const target of targets) (importers.get(target) ?? importers.set(target, []).get(target)).push(file);
  }
  // The vitest projects' globs; tests/performance is the `perf` project, which
  // `vitest related` never runs.
  const testFiles = [...graph.keys()].filter((file) => TEST.test(file) && /^(tests|src)\//.test(file) && !file.startsWith('tests/performance/'));
  const testText = new Map(testFiles.map((file) => [file, read(file)]));
  let fixtures = null;

  const tests = new Set();
  const notes = [];
  if (cores.length) {
    const loops = loopTests(read, graph, testFiles);
    for (const core of cores) {
      const direct = reaching(importers, core, LOOP_BRIDGE);
      for (const file of reaching(importers, core)) if (testText.has(file) && (direct.has(file) || loops.has(file))) tests.add(file);
    }
  }
  for (const leaf of leaves) {
    // 1 and 2: walk importers upwards. Past a barrel, follow only barrels
    // (builtins/<library>/index.ts -> builtins/index.ts) and the tests that
    // import one directly.
    const seen = new Set([leaf]);
    const queue = [leaf];
    let viaBarrel = false;
    while (queue.length) {
      const file = queue.shift();
      const atBarrel = BARREL.test(file);
      for (const importer of importers.get(file) ?? []) {
        if (seen.has(importer)) continue;
        const test = testText.has(importer);
        if (atBarrel && !test && !BARREL.test(importer)) continue;
        seen.add(importer);
        if (BARREL.test(importer)) viaBarrel = true;
        if (test) tests.add(importer);
        queue.push(importer);
      }
    }
    if (!viaBarrel) continue;

    // 3: the node types the leaf (and every builtin file between it and the
    // barrel) defines, named in a test, plus the leaf's own exports.
    const found = nodeTypes(read, seen, importers);
    if (!found) {
      notes.push(`${leaf}: could not tell which node types it defines; left to vitest related`);
      related.push(leaf);
      continue;
    }
    const { types, prefixes } = found;
    const names = exportNames(read(leaf));
    const words = [...types, ...names].map((word) => new RegExp(`(?<![\\w$.])${escape(word)}(?![\\w$])`));
    const mentions = (text) => words.some((word) => word.test(text)) || prefixes.some((prefix) => text.includes(prefix));
    for (const [test, text] of testText) if (mentions(text)) tests.add(test);

    // 4: fixtures that name the node types, and the tests that load them.
    fixtures ??= listFiles(FIXTURE_DIRS, FIXTURE).map((file) => [file, read(file)]);
    for (const [fixture, text] of fixtures) {
      if (![...types, ...prefixes].some((type) => text.includes(type))) continue;
      const base = path.posix.basename(fixture);
      const users = [...testText].filter(([, body]) => body.includes(base)).map(([test]) => test);
      if (!users.length) {
        notes.push(`${leaf}: fixture ${fixture} names its node type and no test names the fixture; left to vitest related`);
        related.push(leaf);
        break;
      }
      for (const user of users) tests.add(user);
    }
  }
  return { related, tests: [...tests].sort(), notes };
}
