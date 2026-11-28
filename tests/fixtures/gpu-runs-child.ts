import { createDawnGpuHost } from '../../src/cli/headlessGpu';
import { createDawnPixelBackend } from '../../src/cli/gpuRunBackend';
import { createSharpKernels } from '../../src/cli/sharpKernels';
import { blurTaps, GPU_BLENDS, packTables } from '../../packages/runtime/src/builtins/image/gpuRuns';
import { jsKernels } from '../../packages/runtime/src/builtins/image/kernelsJs';
import { curvesTables, invertTables, levelsTables } from '../../packages/runtime/src/builtins/image/kernelsU8';
import { planBlur } from '../../packages/runtime/src/builtins/image/vipsPlan';
import type { BlurProps, CompositeProps, CurvesProps, LevelsProps, PixelKernels } from '../../packages/runtime/src/builtins/image/kernelTypes';
import type { ImagePixels } from '../../packages/contracts/src/index';
import type { GpuRunOp } from '../../packages/runtime/src/builtins/image/gpuRuns';

// Executed in a child by tests/gpu-runs-native.test.ts: a native crash must fail
// one test, not kill the runner. Prints one JSON line; {"skip": reason} and exit 0
// when this machine has no Dawn or no adapter.
//
//   ops    every op against libvips (the reference) on a 257x131 image
//   chain  the 4K ten-node chain, twice, counting uploads and readbacks
//   bench  the same chain, 7 repeats, medians (ms) for the GPU run and for libvips
const mode = process.argv[2] ?? 'ops';

const host = createDawnGpuHost();
let device: GPUDevice;
try {
  await host.ensure();
  device = host.device;
} catch (error) {
  console.log(JSON.stringify({ skip: error instanceof Error ? error.message : String(error) }));
  process.exit(0);
}

const sharpKernels = createSharpKernels(async () => (await import('sharp')).default);
const libvips = { ...jsKernels, ...sharpKernels } as PixelKernels;
const backend = createDawnPixelBackend(host);

// Counting: every command encoder's buffer-to-texture copies are uploads, texture-to-buffer copies readbacks.
const counts = { uploads: 0, readbacks: 0 };
const makeEncoder = device.createCommandEncoder.bind(device);
device.createCommandEncoder = ((descriptor?: GPUCommandEncoderDescriptor) => {
  const encoder = makeEncoder(descriptor);
  const upload = encoder.copyBufferToTexture.bind(encoder);
  const readback = encoder.copyTextureToBuffer.bind(encoder);
  encoder.copyBufferToTexture = ((...args: Parameters<GPUCommandEncoder['copyBufferToTexture']>) => { counts.uploads++; return upload(...args); }) as GPUCommandEncoder['copyBufferToTexture'];
  encoder.copyTextureToBuffer = ((...args: Parameters<GPUCommandEncoder['copyTextureToBuffer']>) => { counts.readbacks++; return readback(...args); }) as GPUCommandEncoder['copyTextureToBuffer'];
  return encoder;
}) as typeof device.createCommandEncoder;

function noise(width: number, height: number, seed: number, alpha: 'opaque' | 'varied'): ImagePixels {
  const data = new Uint8ClampedArray(width * height * 4);
  let state = seed >>> 0;
  const next = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state >>> 24; };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      // Smooth gradients plus noise, so blur and blends see both edges and flats.
      data[i] = (x * 255 / width + next() / 4) & 255;
      data[i + 1] = (y * 255 / height + next() / 4) & 255;
      data[i + 2] = ((x + y) * 127 / (width + height) + next() / 2) & 255;
      data[i + 3] = alpha === 'opaque' ? 255 : (x * 3 + y) % 256 < 64 ? next() : (x * 3 + y) % 256;
    }
  }
  return { width, height, data };
}

function compare(a: ImagePixels, b: ImagePixels) {
  if (a.width !== b.width || a.height !== b.height) return { maxDiff: 255, meanDiff: 255, differing: 1, size: 'mismatch' };
  let max = 0;
  let sum = 0;
  let differing = 0;
  for (let i = 0; i < a.data.length; i++) {
    const d = Math.abs(a.data[i]! - b.data[i]!);
    if (d) { differing++; sum += d; if (d > max) max = d; }
  }
  return { maxDiff: max, meanDiff: sum / a.data.length, differing, ratio: differing / a.data.length };
}

interface Step { readonly name: string; readonly op: GpuRunOp; readonly ref: (pixels: ImagePixels, layer: ImagePixels | undefined) => Promise<ImagePixels> }

const levelsProps: LevelsProps = { channel: 'all', inBlack: 0.08, inWhite: 0.92, gamma: 1.3, outBlack: 0.02, outWhite: 0.97 };
const curvesProps: CurvesProps = { master: [[0, 0], [0.3, 0.2], [0.7, 0.85], [1, 1]], red: [[0, 0.05], [1, 0.95]], green: [], blue: [[0, 0], [0.5, 0.6], [1, 1]] };
const levels = (props: LevelsProps = levelsProps): Step => ({ name: 'levels', op: { kind: 'tables', tables: packTables(levelsTables(props)) }, ref: (p) => libvips.levels(p, props) });
const curves: Step = { name: 'curves', op: { kind: 'tables', tables: packTables(curvesTables(curvesProps)) }, ref: (p) => libvips.curves(p, curvesProps) };
const invert = (channels: string): Step => ({ name: `invert-${channels}`, op: { kind: 'tables', tables: packTables(invertTables({ channels })) }, ref: (p) => libvips.invert(p, { channels }) });
const blur = (radius: number): Step => {
  const props: BlurProps = { method: 'gaussian', radius, wrapEdges: false };
  return { name: `blur-${radius}`, op: { kind: 'blur', ...blurTaps(planBlur(props)!) }, ref: (p) => libvips.blur(p, props) };
};
const composite = (blendMode: string, opacity = 1): Step => {
  const props: CompositeProps = { outputResolution: 'input', customResolution: [0, 0], fitMode: 'fill', place: [0, 0], placeScale: 1, blendMode, opacity };
  return { name: `composite-${blendMode}@${opacity}`, op: { kind: 'composite', layer: 0, blend: blendMode, opacity }, ref: (p, layer) => libvips.composite(p, layer!, null, props) };
};

async function viaLibvips(head: ImagePixels, steps: readonly Step[], layers: readonly ImagePixels[]): Promise<ImagePixels> {
  let current = head;
  let layerIndex = 0;
  for (const step of steps) current = await step.ref(current, step.op.kind === 'composite' ? layers[layerIndex++] : undefined);
  return current;
}
function opsOf(steps: readonly Step[]): GpuRunOp[] {
  let layerIndex = 0;
  return steps.map((step) => (step.op.kind === 'composite' ? { ...step.op, layer: layerIndex++ } : step.op));
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

// The 4K chain: Levels, Blur, Levels, Composite, Blur, Levels, Composite, Levels, Blur, Levels.
const chain: Step[] = [levels(), blur(6), levels({ ...levelsProps, gamma: 0.8 }), composite('multiply', 1), blur(3), levels({ ...levelsProps, inBlack: 0.02 }), composite('screen', 0.6), levels({ ...levelsProps, outWhite: 0.9 }), blur(2), levels()];

if (mode === 'ops') {
  const head = noise(257, 131, 1, 'opaque');
  const layer = noise(257, 131, 2, 'varied');
  const opaqueLayer = noise(257, 131, 3, 'opaque');
  const results: Record<string, unknown>[] = [];
  const check = async (step: Step, layers: ImagePixels[], base = head) => {
    const expected = await viaLibvips(base, [step], layers);
    const got = await backend.run(base, layers, opsOf([step]));
    results.push({ name: step.name, ...compare(got, expected) });
  };
  for (const step of [levels(), levels({ ...levelsProps, channel: 'g' }), curves, invert('rgb'), invert('rgba'), invert('alpha')]) await check(step, []);
  for (const radius of [1, 2, 3, 6, 15]) await check(blur(radius), []);
  for (const blend of [...GPU_BLENDS].filter((name) => name !== 'linear-dodge')) {
    await check(composite(blend, 1), [layer]);
    await check(composite(blend, 0.6), [layer]);
    await check(composite(blend, 1), [opaqueLayer]);
  }
  await check(composite('linear-dodge', 1), [layer]);
  console.log(JSON.stringify({ mode, ok: true, results }));
} else if (mode === 'chain' || mode === 'bench') {
  const head = noise(3840, 2160, 1, 'opaque');
  const layers = [noise(3840, 2160, 2, 'opaque'), noise(3840, 2160, 3, 'opaque')];
  const ops = opsOf(chain);
  if (mode === 'chain') {
    const expected = await viaLibvips(head, chain, layers);
    const runs: Record<string, unknown>[] = [];
    for (let run = 0; run < 2; run++) {
      counts.uploads = 0;
      counts.readbacks = 0;
      const got = await backend.run(head, layers, ops);
      runs.push({ uploads: counts.uploads, readbacks: counts.readbacks, ...compare(got, expected) });
    }
    console.log(JSON.stringify({ mode, ok: true, layers: layers.length, runs }));
  } else {
    await backend.run(head, layers, ops);
    await viaLibvips(head, chain, layers);
    const gpu: number[] = [];
    const vips: number[] = [];
    for (let i = 0; i < 7; i++) {
      let t = performance.now();
      await backend.run(head, layers, ops);
      gpu.push(performance.now() - t);
      t = performance.now();
      await viaLibvips(head, chain, layers);
      vips.push(performance.now() - t);
    }
    console.log(JSON.stringify({ mode, ok: true, gpuMs: median(gpu), libvipsMs: median(vips), gpuAll: gpu, libvipsAll: vips }));
  }
} else {
  throw new Error(`unknown mode ${mode}`);
}
await host.dispose();
