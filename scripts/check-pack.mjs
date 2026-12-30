#!/usr/bin/env node
/**
 * Release check: every bare import in the packed JavaScript must be something
 * an installed @field/cascade can resolve: a node builtin, the package itself
 * (`@field/cascade/...`), or a name in dependencies / peerDependencies /
 * optionalDependencies. 0.26.4 shipped dist/cli importing the unpublished
 * workspace package `@cascade/runtime/...`, so every CLI command failed with
 * ERR_MODULE_NOT_FOUND after a fresh install, and nothing here noticed.
 *
 * Scans the tarball `npm pack` produces from the current dist/ (scripts
 * ignored, so it never rebuilds): runs in `prepack` right after the build, so
 * `npm publish` and `npm pack` check a fresh dist, and in verify against
 * whatever dist/ this checkout has.
 *
 * `--install` also installs the tarball into a scratch project with
 * `npm install --offline` and runs `cascade --version` and `cascade check`
 * from it. Offline, so it needs the dependencies in the npm cache; when they
 * are not it says so and the static scan stands alone (`--install=required`
 * fails instead).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { build } from 'esbuild';

const root = resolve(import.meta.dirname, '..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const installArg = process.argv.find((arg) => arg.startsWith('--install'));
const installRequired = installArg === '--install=required';

/**
 * Bare imports that may stay unlisted, each guarded where it is used. Anything
 * else unlisted fails the check, dynamic or not.
 */
const ALLOWED_UNLISTED = new Map([
  // Empty: wasm-vips, the last entry, is now an optional peer (package.json)
  // that Studio loads from /vendor/wasm-vips/ at run time, never a bare import.
]);

/** What cascadeRuntimePlugin (server/src/compile.ts) resolves for shipped runtime .ts. */
const COMPILE_RESOLVED = /^(?:cascade\/(?:io|image|gpu|piece|shell|net|config|stage|contracts)|@cascade\/contracts)$/;

const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const declared = new Set([
  manifest.name,
  ...Object.keys(manifest.dependencies ?? {}),
  ...Object.keys(manifest.peerDependencies ?? {}),
  ...Object.keys(manifest.optionalDependencies ?? {}),
]);
const builtins = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));

const packageName = (specifier) => {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
};
const isBare = (specifier) => !/^(?:\.{1,2}\/|\/|[a-z][a-z0-9+.-]*:)/i.test(specifier) || specifier.startsWith('node:');

function walk(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

/** Every bare specifier esbuild sees in `files`: static, dynamic and require. */
async function bareImports(files, absWorkingDir) {
  const found = [];
  await build({
    entryPoints: files,
    absWorkingDir,
    bundle: true,
    write: false,
    logLevel: 'silent',
    platform: 'node',
    format: 'esm',
    outdir: join(absWorkingDir, '.check-pack-out'),
    loader: { '.ts': 'ts', '.js': 'js', '.mjs': 'js', '.cjs': 'js' },
    plugins: [{
      name: 'record-imports',
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, (args) => {
          if (args.kind === 'entry-point') return undefined;
          if (isBare(args.path)) found.push({ specifier: args.path, kind: args.kind, file: relative(absWorkingDir, args.importer) });
          return { path: args.path, external: true };
        });
      },
    }],
  });
  return found;
}

const temporary = realpathSync(mkdtempSync(join(tmpdir(), 'cascade-check-pack-')));
try {
  // npm 10 prints an array of packed entries; npm 12 an object keyed by package name.
  const packedJson = JSON.parse(execFileSync(npm, ['pack', '--json', '--ignore-scripts', '--pack-destination', temporary], { cwd: root, encoding: 'utf8' }));
  const packed = Array.isArray(packedJson) ? packedJson[0] : packedJson.filename ? packedJson : Object.values(packedJson)[0];
  const tarball = join(temporary, packed.filename);
  const unpacked = join(temporary, 'unpacked');
  mkdirSync(unpacked);
  execFileSync('tar', ['-xzf', tarball, '-C', unpacked]);
  const packageRoot = join(unpacked, 'package');

  const sources = walk(packageRoot).filter((file) => /\.(?:m?js|cjs)$/.test(file) || (/\.ts$/.test(file) && !file.endsWith('.d.ts')));
  if (!sources.some((file) => file.endsWith(join('dist', 'cli', 'index.js')))) throw new Error('packed tarball has no dist/cli/index.js: build first (`npm run build:cli`)');

  const problems = [];
  for (const { specifier, kind, file } of await bareImports(sources, packageRoot)) {
    // dist/cli/runtime/*.ts is not run as is: server/src/compile.ts compiles it
    // into project nodes and resolves exactly these from the install itself.
    if (file.endsWith('.ts') && COMPILE_RESOLVED.test(specifier)) continue;
    const name = packageName(specifier);
    if (builtins.has(specifier) || builtins.has(name) || declared.has(name) || ALLOWED_UNLISTED.has(name)) continue;
    problems.push(`${file}: ${kind} '${specifier}'`);
  }
  const unique = [...new Set(problems)].sort();
  if (unique.length) {
    console.error(`[check-pack] ${unique.length} import(s) in the packed ${manifest.name}@${manifest.version} that an install cannot resolve (not a builtin, not in dependencies/peerDependencies/optionalDependencies):`);
    for (const line of unique) console.error(`  ${line}`);
    console.error('[check-pack] Bundle workspace packages (scripts/build-cli.mjs) or declare the dependency.');
    process.exit(1);
  }
  console.log(`[check-pack] ${sources.length} packed JS/TS files: every bare import is a builtin, ${manifest.name} itself or a declared dependency`);

  // Optional browser packages Studio serves from node_modules (server/src/vendorAssets.ts) must not ride
  // along in the tarball, nor the .br/.gz copies builds used to write beside every file.
  const vendored = walk(packageRoot).map((file) => relative(packageRoot, file)).filter((file) => /(?:^|\/)vips[^/]*\.wasm$|\.(?:br|gz)$/.test(file));
  if (vendored.length) {
    console.error(`[check-pack] the packed tarball carries files that belong to optional packages or the serve-time compression cache:`);
    for (const file of vendored) console.error(`  ${file}`);
    console.error('[check-pack] Rebuild from clean (rm -rf dist; npm run build).');
    process.exit(1);
  }

  if (installArg) {
    const consumer = join(temporary, 'consumer');
    mkdirSync(consumer);
    writeFileSync(join(consumer, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
    const install = spawnSync(npm, ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', tarball], { cwd: consumer, encoding: 'utf8' });
    if (install.status !== 0) {
      const reason = (install.stderr || install.stdout).trim().split('\n').slice(-3).join(' | ');
      if (installRequired) throw new Error(`offline install of the tarball failed: ${reason}`);
      console.log(`[check-pack] install smoke skipped: offline install failed (dependencies not in the npm cache?): ${reason}`);
    } else {
      const cli = join(consumer, 'node_modules', '.bin', 'cascade');
      execFileSync(cli, ['--version'], { cwd: consumer, stdio: 'inherit' });
      writeFileSync(join(consumer, 'index.cascade'), JSON.stringify({ version: '0.2', nodes: [{ id: 'rectangle', module: 'cascade.geo.Rectangle' }], connections: [] }));
      execFileSync(cli, ['check', 'index.cascade'], { cwd: consumer, stdio: 'inherit' });
      console.log('[check-pack] installed tarball: cascade --version and cascade check passed');
    }
  }
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
