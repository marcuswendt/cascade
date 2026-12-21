import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const temporary = mkdtempSync(join(tmpdir(), 'cascade-package-smoke-'));

try {
  execFileSync('npm', ['run', 'prepack'], { cwd: root, stdio: 'inherit' });
  const packed = JSON.parse(execFileSync('npm', [
    'pack', '--json', '--ignore-scripts', '--pack-destination', temporary,
  ], { cwd: root, encoding: 'utf8' }));
  const tarball = join(temporary, (Array.isArray(packed) ? packed[0] : packed.filename ? packed : Object.values(packed)[0]).filename);
  const consumerRoot = join(temporary, 'consumer');
  writeFileSync(join(temporary, 'package.json'), JSON.stringify({ private: true }));
  execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--prefix', consumerRoot, `cascade@${tarball}`], {
    cwd: temporary,
    stdio: 'inherit',
  });
  const packageRoot = join(temporary, 'consumer', 'node_modules', 'cascade');
  if (!readFileSync(join(packageRoot, 'doc', 'HEADLESS_GPU.md'), 'utf8').includes('--timeout')) {
    throw new Error('Packed package is missing the headless GPU guide');
  }

  if (readdirSync(join(packageRoot, 'dist', 'runtime')).includes('legacy')) {
    throw new Error('Packed runtime contains the private legacy adapter');
  }

  const consumerManifest = JSON.parse(readFileSync(join(consumerRoot, 'package.json'), 'utf8'));
  writeFileSync(join(consumerRoot, 'package.json'), JSON.stringify({ ...consumerManifest, type: 'module' }));
  writeFileSync(join(consumerRoot, 'imports.mjs'), `
    import * as contracts from 'cascade/contracts';
    import * as schema from 'cascade/contracts/schema';
    import * as runtime from 'cascade/runtime';
    import * as nodeHost from 'cascade/runtime/node';
    import * as browserHost from 'cascade/runtime/browser';
    import * as extract from 'cascade/runtime/definition/extract';
    import * as camera from 'cascade/runtime/camera';
    import * as scene from 'cascade/runtime/scene';
    import * as shell from 'cascade/shell';
    import * as stage from 'cascade/stage';
    import * as io from 'cascade/io';
    import * as net from 'cascade/net';
    import * as gpu from 'cascade/gpu';
    import * as image from 'cascade/image';
    import * as player from 'cascade/player';
    for (const [name, value] of Object.entries({ contracts, schema, runtime, nodeHost, browserHost, extract, camera, scene, shell, stage, io, net, gpu, image, player })) {
      if (!Object.keys(value).length) throw new Error(name + ' has no exports');
    }
  `);
  writeFileSync(join(consumerRoot, 'types.ts'), `
    import type { NodeDefinition } from 'cascade/contracts';
    import type { ProjectPanelApi, ProjectPanelModule } from 'cascade/studio/panel';
    import { createRuntime } from 'cascade/runtime';
    import { createGpuHost } from 'cascade/runtime';
    import { readTexture } from 'cascade/gpu';
    import { surface, readImage, writeImage, registerFont } from 'cascade/image';
    import { mountPlayer, type PlayerController } from 'cascade/player';
    import { run } from 'cascade/shell';
    import { runStage, stageAvailable } from 'cascade/stage';
    import { cameraBasis, horizontalFov, verticalFov, frameAspect, viewMatrix, projectionMatrix, lookAtRotation } from 'cascade/runtime/camera';
    import { sceneBounds, sceneDimensionality } from 'cascade/runtime/scene';
    import { asScene, isScene, sceneFromGeometry, EMPTY_SCENE, LIGHT_DEFAULTS } from 'cascade/contracts';
    declare const definition: NodeDefinition;
    declare const api: ProjectPanelApi;
    declare const panel: ProjectPanelModule;
    declare const player: PlayerController;
    void mountPlayer; void player.seek; void player.downloadOutput;
    void definition; void api; void panel; void createRuntime; void createGpuHost; void readTexture; void run; void runStage; void stageAvailable;
    // Named one by one rather than as a namespace: the failure this catches is
    // a helper that exists in the source and never reaches the package, and a
    // namespace import passes whether or not any given name is in it.
    void cameraBasis; void horizontalFov; void verticalFov; void frameAspect;
    void viewMatrix; void projectionMatrix; void lookAtRotation;
    void sceneBounds; void sceneDimensionality;
    void surface; void readImage; void writeImage; void registerFont;
    void asScene; void isScene; void sceneFromGeometry; void EMPTY_SCENE; void LIGHT_DEFAULTS;
  `);

  execFileSync(process.execPath, ['imports.mjs'], { cwd: consumerRoot, stdio: 'inherit' });
  execFileSync(process.execPath, [join(packageRoot, 'dist', 'cli', 'index.js'), '--version'], {
    cwd: consumerRoot,
    stdio: 'inherit',
  });
  execFileSync(process.execPath, [join(root, 'node_modules', 'typescript', 'bin', 'tsc'),
    '--noEmit', '--strict', '--target', 'ES2022', '--module', 'NodeNext',
    '--moduleResolution', 'NodeNext', join(consumerRoot, 'types.ts'),
  ], { cwd: consumerRoot, stdio: 'inherit' });

  writeFileSync(join(consumerRoot, 'player.cascade'), JSON.stringify({ version: '0.2',
    nodes: [{ id: 'rectangle', module: 'cascade.geo.Rectangle' }], connections: [] }));
  execFileSync(process.execPath, [join(packageRoot, 'dist/cli/index.js'),
    'build', 'player.cascade', '--out', 'player-web'], { cwd: consumerRoot, stdio: 'inherit' });
  if (!readFileSync(join(consumerRoot, 'player-web', 'embed.js'), 'utf8').includes('player.html')) {
    throw new Error('Packed player build is missing its relative embed entry');
  }
  if (!readFileSync(join(packageRoot, 'doc', 'WEB_PLAYER.md'), 'utf8').includes('cascade build')) {
    throw new Error('Packed package is missing the browser player guide');
  }
  if (process.env.CASCADE_TEST_PLAYER === '1') {
    execFileSync(process.execPath, [join(root, 'scripts', 'smoke-player.mjs')], {
      cwd: consumerRoot, stdio: 'inherit', timeout: 120000,
      env: { ...process.env, CASCADE_PLAYER_CLI: join(packageRoot, 'dist/cli/index.js') },
    });
  }

  const linkedConsumerRoot = join(temporary, 'linked-consumer');
  mkdirSync(join(linkedConsumerRoot, 'node_modules'), { recursive: true });
  symlinkSync(root, join(linkedConsumerRoot, 'node_modules', 'cascade'), 'dir');
  writeFileSync(join(linkedConsumerRoot, 'package.json'), JSON.stringify({ type: 'module' }));
  writeFileSync(join(linkedConsumerRoot, 'types.ts'), `
    import type { NodeDefinition } from 'cascade/contracts';
    import { createRuntime } from 'cascade/runtime';
    import { run } from 'cascade/shell';
    declare const definition: NodeDefinition;
    void definition; void createRuntime; void run;
  `);
  execFileSync(process.execPath, [join(root, 'node_modules', 'typescript', 'bin', 'tsc'),
    '--noEmit', '--strict', '--target', 'ES2022', '--module', 'ESNext',
    '--moduleResolution', 'Bundler', join(linkedConsumerRoot, 'types.ts'),
  ], { cwd: linkedConsumerRoot, stdio: 'inherit' });

  const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  if (process.env.CASCADE_TEST_DAWN === '1' || process.argv.includes('--dawn')) {
    mkdirSync(join(consumerRoot, 'nodes', 'GpuImage'), { recursive: true });
    writeFileSync(join(consumerRoot, 'cascade.json'), JSON.stringify({ name: 'dawn-package-smoke' }));
    writeFileSync(join(consumerRoot, 'nodes', 'GpuImage', 'index.ts'), readFileSync(join(root, 'tests/fixtures/dawn-image-node.ts.txt')));
    writeFileSync(join(consumerRoot, 'index.cascade'), JSON.stringify({ version: '0.2',
      nodes: [{ id: 'image', module: 'project.GpuImage', source: 'project', position: [0, 0] }], connections: [] }));
    // `--json` prints exactly one `{ ok, data }` envelope; the manifest is its data.
    const stdout = execFileSync(process.execPath, [join(packageRoot, 'dist/cli/index.js'),
      'run', 'index.cascade', '--frames', '1-2', '--json', '--timeout', '30000'],
    { cwd: consumerRoot, encoding: 'utf8', timeout: 35_000 });
    const lines = stdout.trim().split('\n');
    if (lines.length !== 1) throw new Error(`run --json --timeout printed ${lines.length} lines, expected one envelope`);
    const envelope = JSON.parse(lines[0]);
    if (!envelope.ok) throw new Error(`Dawn run failed: ${envelope.error?.message}`);
    const result = envelope.data;
    if (result.files.length !== 2 || result.gpu?.renderer !== 'dawn') throw new Error('Missing Dawn image manifest');
    const { default: sharp } = await import('sharp');
    for (const [index, file] of result.files.entries()) {
      const { data, info } = await sharp(join(consumerRoot, file)).raw().toBuffer({ resolveWithObject: true });
      if (info.width !== 65 || info.height !== 3 || Math.abs(data[0] - (index + 1) * 255 / 4) > 1 || data[1] !== 128) {
        throw new Error('Packed Dawn renderer produced incorrect pixels');
      }
    }
    console.log('Packed Dawn: animated PNGs, JSON manifest, supervised process and natural exit passed');
  }

  // Remove exactly the optional native renderer. `--omit=optional` would also
  // remove esbuild's platform binary, causing the project node to fail during
  // compilation before it could exercise Cascade's Dawn diagnostic.
  rmSync(join(consumerRoot, 'node_modules', 'webgpu'), { recursive: true, force: true });
  writeFileSync(join(consumerRoot, 'cpu.cascade'), JSON.stringify({ version: '0.2',
    nodes: [{ id: 'pass', module: 'cascade.core.Null', inputs: { input: 1 } }], connections: [] }));
  execFileSync(process.execPath, [join(packageRoot, 'dist/cli/index.js'), 'run', 'cpu.cascade'], {
    cwd: consumerRoot,
    stdio: 'inherit',
  });
  mkdirSync(join(consumerRoot, 'nodes', 'GpuImage'), { recursive: true });
  writeFileSync(join(consumerRoot, 'cascade.json'), JSON.stringify({ name: 'dawn-absent-smoke' }));
  writeFileSync(join(consumerRoot, 'nodes', 'GpuImage', 'index.ts'), readFileSync(join(root, 'tests/fixtures/dawn-image-node.ts.txt')));
  writeFileSync(join(consumerRoot, 'gpu.cascade'), JSON.stringify({ version: '0.2',
    nodes: [{ id: 'image', module: 'project.GpuImage', source: 'project', position: [0, 0] }], connections: [] }));
  const missingGpu = spawnSync(process.execPath, [join(packageRoot, 'dist/cli/index.js'),
    'run', 'gpu.cascade', '--frames', '1', '--json'], {
    cwd: consumerRoot,
    encoding: 'utf8',
    timeout: 30_000,
  });
  // `run --json` reports a failure as `{ ok: false, error: { message } }` on stdout.
  let missingGpuMessage = missingGpu.stderr;
  try { missingGpuMessage += JSON.parse(missingGpu.stdout).error?.message ?? ''; } catch { /* not JSON */ }
  if (missingGpu.status === 0 || !missingGpuMessage.includes('Cascade cannot load the optional Dawn WebGPU renderer')) {
    throw new Error(`Packed GPU run without optional dependencies returned the wrong diagnostic (status ${missingGpu.status}, signal ${missingGpu.signal}, error ${missingGpu.error?.message ?? 'none'}):\nstderr: ${missingGpu.stderr}\nstdout: ${missingGpu.stdout}`);
  }
  console.log('Packed optional-absent: CPU run passed and GPU run returned the Dawn install diagnostic');
  console.log(`Packed ${manifest.name}@${manifest.version}: imports, CLI, installed types, and linked types passed`);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
