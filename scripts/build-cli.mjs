import { build } from 'esbuild';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';

// CASCADE_DIST_DIR is set by scripts/build.mjs, which builds into a staging
// directory and swaps it in only when every step succeeded.
const DIST = resolve(process.env.CASCADE_DIST_DIR ?? 'dist');
const outputDirectory = resolve(DIST, 'cli');
rmSync(outputDirectory, { recursive: true, force: true });
mkdirSync(resolve(outputDirectory, 'runtime'), { recursive: true });
mkdirSync(resolve(DIST, 'studio'), { recursive: true });

// Split, so each verb's handler (and the packages it imports: typescript,
// esbuild, sharp, express) loads only when that verb runs. One file hoisted
// every package import to the top and `cascade --version` paid for all of
// them. Chunks sit beside index.js, so `import.meta.url` paths still resolve
// from dist/cli/. tests/cli-cold-start.test.ts measures the start-up closure.
await build({
  // The band-kernel worker and the kernel modules it imports are entries of their own, flat beside
  // index.js, because the runtime finds them by `import.meta.url` (packages/runtime/src/kernels/pool.ts).
  entryPoints: {
    index: 'src/cli/index.ts',
    kernelWorker: 'packages/runtime/src/kernels/kernelWorker.ts',
    noiseKernel: 'packages/runtime/src/builtins/image/noiseKernel.ts',
    vignetteKernel: 'packages/runtime/src/builtins/image/vignetteKernel.ts',
  },
  outdir: outputDirectory,
  splitting: true,
  bundle: true,
  packages: 'external',
  alias: {
    '@cascade/contracts': resolve('packages', 'contracts', 'src', 'index.ts'),
    '@cascade/runtime/animation': resolve('packages', 'runtime', 'src', 'animation', 'index.ts'),
    '@cascade/runtime/camera': resolve('packages', 'runtime', 'src', 'camera', 'index.ts'),
    '@cascade/runtime/definition/extract': resolve('packages', 'runtime', 'src', 'definition', 'extract.ts'),
    '@cascade/runtime/expressions': resolve('packages', 'runtime', 'src', 'expressions', 'index.ts'),
    '@cascade/runtime/params': resolve('packages', 'runtime', 'src', 'params', 'index.ts'),
  },
  platform: 'node',
  target: 'node20',
  format: 'esm',
  sourcemap: true,
  tsconfig: 'tsconfig.json'
});

writeFileSync(resolve(DIST, 'shell.d.ts'), `export {
  ShellProcessError,
  type ShellProcessErrorKind,
  type ShellRunOptions,
  type ShellRunResult,
} from '@field/cascade/contracts';
export declare function run(command: string, args?: readonly string[], options?: import('@field/cascade/contracts').ShellRunOptions): Promise<import('@field/cascade/contracts').ShellRunResult>;
export declare function runJson<T = unknown>(command: string, args?: readonly string[], options?: import('@field/cascade/contracts').ShellRunOptions): Promise<T>;
`);
writeFileSync(resolve(DIST, 'stage.d.ts'), `export interface StageBridge {
  (stage: string, args: Record<string, unknown>): Promise<unknown>;
}
export declare function installStageBridge(bridge: StageBridge | null): () => void;
export declare function stageAvailable(): Promise<boolean>;
export declare function runStage<T = unknown>(stage: string, args?: Record<string, unknown>): Promise<T>;
export declare function cachePath(nodeId: string, suffix: string): string;
`);

cpSync(resolve('src', 'studio', 'panel.ts'), resolve(DIST, 'studio', 'panel.d.ts'));

await build({
  entryPoints: ['server/src/runtime/stage.ts'],
  outfile: resolve(DIST, 'stage.js'),
  bundle: true,
  platform: 'browser',
  target: 'es2022',
  format: 'esm',
  packages: 'external',
  sourcemap: true
});

// `cascade/io` and `cascade/net` are the two shims a project uses most, and
// neither was in the package exports — so the compile plugin resolved them
// happily while the project's own `tsc` reported "Cannot find module
// 'cascade/io'". A node that runs but does not typecheck is a bad trade, and
// `npm run check` in a sketch is the thing that catches real mistakes.
//
// Declarations are generated from the source rather than hand-written like
// shell's and stage's, because a hand-written declaration for nineteen exports
// drifts the first time somebody adds one.
execFileSync(
  process.execPath,
  [
    resolve('node_modules', 'typescript', 'bin', 'tsc'),
    '--ignoreConfig',
    'server/src/runtime/io.ts',
    'server/src/runtime/image.ts',
    'server/src/runtime/net.ts',
    'server/src/runtime/gpu.ts',
    '--declaration',
    '--emitDeclarationOnly',
    '--outDir', resolve(DIST),
    '--target', 'es2022',
    '--module', 'esnext',
    '--moduleResolution', 'bundler',
    '--skipLibCheck',
    '--lib', 'es2022,dom'
  ],
  { stdio: 'inherit' }
);

for (const shim of ['io', 'image', 'net', 'gpu']) {
  await build({
    entryPoints: [`server/src/runtime/${shim}.ts`],
    outfile: resolve(DIST, `${shim}.js`),
    bundle: true,
    platform: 'browser',
    target: 'es2022',
    format: 'esm',
    packages: 'external',
    sourcemap: true
  });
}

await build({
  entryPoints: ['server/src/runtime/shell.ts'],
  outfile: resolve(DIST, 'shell.js'),
  bundle: true,
  platform: 'browser',
  target: 'es2022',
  format: 'esm',
  packages: 'external',
  alias: { '@cascade/contracts': resolve('packages', 'contracts', 'src', 'index.ts') },
  sourcemap: true
});

// Every runtime module the server ships, read from the directory rather than
// listed here: a module missing from the CLI's copy fails as "cascade/<name>
// runtime not found", which reads like a broken node rather than a short build.
for (const name of readdirSync(resolve('server', 'src', 'runtime'))
  .filter((file) => file.endsWith('.ts'))
  .map((file) => file.replace(/\.ts$/, ''))) {
  cpSync(resolve('server', 'src', 'runtime', `${name}.ts`), resolve(outputDirectory, 'runtime', `${name}.ts`));
}

chmodSync(resolve(outputDirectory, 'index.js'), 0o755);

// The player is an application host, not another package or a Studio bundle.
// Runtime/IO imports stay external here so the static project build resolves
// one copy of each alongside its custom nodes.
rmSync(resolve(DIST, 'player'), { recursive: true, force: true });
await build({
  entryPoints: ['src/player/app.ts', 'src/player/embed.ts', 'src/player/editor.ts', 'src/player/editorEngine.ts'],
  outdir: resolve(DIST, 'player'),
  bundle: true,
  platform: 'browser',
  target: 'es2022',
  format: 'esm',
  plugins: [{
    name: 'player-public-runtime',
    setup(builder) {
      builder.onResolve({ filter: /(?:packages\/(?:runtime|contracts)\/src\/|^@cascade\/|server\/src\/runtime\/io)/ }, args => {
        if (args.path.includes('server/src/runtime/io')) return { path: '@field/cascade/io', external: true };
        if (args.path.includes('contracts')) return { path: '@field/cascade/contracts', external: true };
        const runtimePath = args.path.replace(/^.*packages\/runtime\/src\//, '').replace(/^@cascade\/runtime\/?/, '').replace(/\.(?:js|ts)$/, '');
        const subpaths = { '': '', index: '', runtime: '', gpu: '', browser: '/browser', 'geometry/render': '/render', 'scene/index': '/scene', 'camera/index': '/camera', camera: '/camera', scene: '/scene', render: '/render', 'editor/index': '/editor' };
        if (!(runtimePath in subpaths)) return { errors: [{ text: `Player needs a public runtime export for ${args.path}` }] };
        return { path: `@field/cascade/runtime${subpaths[runtimePath]}`, external: true };
      });
    },
  }],
});

const playerDeclarations = mkdtempSync(resolve(tmpdir(), 'cascade-player-types-'));
try {
  execFileSync(process.execPath, [
    resolve('node_modules', 'typescript', 'bin', 'tsc'), '--ignoreConfig',
    'src/player/embed.ts', '--declaration', '--emitDeclarationOnly',
    '--rootDir', '.', '--outDir', playerDeclarations,
    '--target', 'es2022', '--module', 'esnext', '--moduleResolution', 'bundler',
    '--skipLibCheck', '--lib', 'es2022,dom',
  ], { stdio: 'inherit' });
  for (const name of readdirSync(resolve(playerDeclarations, 'src', 'player'))) {
    if (name.endsWith('.d.ts')) cpSync(resolve(playerDeclarations, 'src', 'player', name), resolve(DIST, 'player', name));
  }
} finally {
  rmSync(playerDeclarations, { recursive: true, force: true });
}
