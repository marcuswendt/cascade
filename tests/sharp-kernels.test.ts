/**
 * The libvips kernels against the JS reference kernels. The JS kernels are the
 * reference and the goldens (image-golden.test.ts) stay on them; libvips is the
 * fast path of the headless host and may differ by the filter, the blend
 * arithmetic and the edge handling. The tolerance per node is stated here:
 * the largest and the mean per-channel difference (0-255) over the image, and
 * the share of channel values more than 2 levels off. Edge-only differences
 * (Transform's antialiased border against JS's hard cut) show in `max` and
 * `share`, never in `mean`, which is why `max` is not bounded for Transform.
 */
import { describe, expect, it } from 'vitest';
import type { ImagePixels } from '../packages/contracts/src/index.js';
import { jsKernels } from '../packages/runtime/src/builtins/image/kernelsJs.js';
import { createSharpKernels } from '../src/cli/sharpKernels.js';

const sharp = await import('sharp').then((module) => module.default).catch(() => null);
const native = createSharpKernels(async () => {
  if (!sharp) throw new Error('sharp unavailable');
  return sharp;
});

const W = 320;
const H = 240;

/** A deterministic "photo": smooth colour, hard edges, a little noise. */
function photo(seed: number, alpha: (x: number, y: number) => number = () => 255): ImagePixels {
  const data = new Uint8ClampedArray(W * H * 4);
  let state = seed;
  const noise = () => ((state = (state * 1664525 + 1013904223) >>> 0) / 4294967296 - 0.5) * 10;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const edge = (Math.floor(x / 40) + Math.floor(y / 40)) % 2 ? 40 : 0;
      data[i] = 128 + 100 * Math.sin((x + seed) / 31) + edge + noise();
      data[i + 1] = 128 + 100 * Math.cos((y + seed) / 23) - edge + noise();
      data[i + 2] = (255 * (x + y)) / (W + H) + noise();
      data[i + 3] = alpha(x, y);
    }
  }
  return { width: W, height: H, data };
}

const base = photo(1);
const layer = photo(7);
const ramp = photo(7, (x) => Math.round((255 * x) / W));

interface Diff { readonly max: number; readonly mean: number; readonly share: number }
function diff(a: ImagePixels, b: ImagePixels): Diff {
  expect([b.width, b.height]).toEqual([a.width, a.height]);
  let max = 0;
  let sum = 0;
  let off = 0;
  for (let i = 0; i < a.data.length; i++) {
    const d = Math.abs(a.data[i]! - b.data[i]!);
    if (d > max) max = d;
    sum += d;
    if (d > 2) off++;
  }
  return { max, mean: sum / a.data.length, share: off / a.data.length };
}

const transform = (over: object = {}) => ({
  translate: [30, -20], rotation: 12, scale: [1.1, 1.1], uniformScale: true, pivot: 'center', customPivot: [0.5, 0.5],
  filter: 'bilinear', wrap: 'transparent', ...over,
});
const composite = (over: object = {}) => ({
  outputResolution: 'input1', customResolution: [0, 0], fitMode: 'fill', place: [0, 0], placeScale: 1, blendMode: 'multiply', opacity: 0.7, ...over,
});

/** name, tolerance { max (null: edge pixels, unbounded), mean, share }, the call on either backend. */
type Kernels = typeof jsKernels;
const CASES: ReadonlyArray<readonly [string, { max: number | null; mean: number; share: number }, (k: Kernels) => Promise<ImagePixels>]> = [
  ['Resize 0.5 (area shrink)', { max: 40, mean: 3, share: 0.35 }, (k) => k.resample(base, W / 2, H / 2)],
  ['Resize 0.3 (area shrink)', { max: 40, mean: 3, share: 0.35 }, (k) => k.resample(base, Math.round(W * 0.3), Math.round(H * 0.3))],
  ['Resize 0.7 (bilinear)', { max: 2, mean: 0.6, share: 0 }, (k) => k.resample(base, Math.round(W * 0.7), Math.round(H * 0.7))],
  ['Resize 1.5 (upscale)', { max: 2, mean: 0.6, share: 0 }, (k) => k.resample(base, W * 1.5, H * 1.5)],
  ['Resize 2 (upscale)', { max: 2, mean: 0.6, share: 0 }, (k) => k.resample(base, W * 2, H * 2)],
  ['Transform rotate, scale, move', { max: null, mean: 1, share: 0.01 }, (k) => k.transform(base, transform())],
  ['Transform move by 15.5 px', { max: null, mean: 2, share: 0.02 }, (k) => k.transform(base, transform({ rotation: 0, scale: [1, 1], translate: [15.5, -8.25] }))],
  ['Transform shrink and move', { max: null, mean: 1, share: 0.01 }, (k) => k.transform(base, transform({ rotation: 0, scale: [0.5, 0.5], translate: [60, 40] }))],
  ['Composite normal, opaque layer', { max: 1, mean: 0.5, share: 0 }, (k) => k.composite(base, layer, null, composite({ blendMode: 'normal', opacity: 1 }))],
  ['Composite normal 0.6, soft alpha', { max: 2, mean: 0.8, share: 0 }, (k) => k.composite(base, ramp, null, composite({ blendMode: 'normal', opacity: 0.6 }))],
  ['Composite multiply 0.7', { max: 3, mean: 1, share: 0.01 }, (k) => k.composite(base, layer, null, composite())],
  ['Composite screen 0.7', { max: 3, mean: 1, share: 0.01 }, (k) => k.composite(base, layer, null, composite({ blendMode: 'screen' }))],
  ['Composite overlay 0.7, soft alpha', { max: 3, mean: 1, share: 0.01 }, (k) => k.composite(base, ramp, null, composite({ blendMode: 'overlay' }))],
  ['Composite multiply, placed at half size', { max: 3, mean: 1, share: 0.02 }, (k) => k.composite(base, layer, null, composite({ place: [40, 20], placeScale: 0.5 }))],
  ['Blur box r6', { max: 8, mean: 1, share: 0.05 }, (k) => k.blur(base, { method: 'box', radius: 6, wrapEdges: false })],
  ['Blur gaussian r6', { max: 4, mean: 0.8, share: 0.01 }, (k) => k.blur(base, { method: 'gaussian', radius: 6, wrapEdges: false })],
  ['Feather colour r6', { max: 4, mean: 0.8, share: 0.01 }, (k) => k.feather(base, { radius: 6, target: 'color' })],
  ['Feather alpha r6', { max: 2, mean: 0.5, share: 0 }, (k) => k.feather(ramp, { radius: 6, target: 'alpha' })],
];

describe.skipIf(!sharp)('libvips kernels against the JS reference', () => {
  it('reports itself as libvips', () => {
    expect(native.backend).toBe('libvips');
  });

  for (const [name, tolerance, run] of CASES) {
    it(`${name}: within the stated tolerance`, async () => {
      const result = diff(await run(jsKernels), await run(native as Kernels));
      if (process.env.CASCADE_KERNEL_REPORT) console.log(`${name}: max ${result.max}, mean ${result.mean.toFixed(3)}, share>2 ${(100 * result.share).toFixed(3)}%`);
      if (tolerance.max !== null) expect(result.max).toBeLessThanOrEqual(tolerance.max);
      expect(result.mean).toBeLessThanOrEqual(tolerance.mean);
      expect(result.share).toBeLessThanOrEqual(tolerance.share);
    });
  }

  it('Transform lines up at any frame size (the window origin is rounded, not floored)', async () => {
    for (const [w, h] of [[333, 251], [400, 300], [257, 199], [500, 375], [361, 270]] as const) {
      const frame = await jsKernels.resample(base, w, h);
      const result = diff(await jsKernels.transform(frame, transform() as never), await native.transform!(frame, transform() as never));
      expect(result.mean, `${w}x${h}`).toBeLessThanOrEqual(2);
    }
  });

  it('Transform edges: only a border differs, the interior agrees', async () => {
    const [a, b] = [await jsKernels.transform(base, transform({ rotation: 0, scale: [1, 1], translate: [0, 0] })), await native.transform!(base, transform({ rotation: 0, scale: [1, 1], translate: [0, 0] }) as never)];
    // Identity transform: pixels inside a 2 px border are the source's own.
    for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) for (let c = 0; c < 4; c++) expect(Math.abs(a.data[(y * W + x) * 4 + c]! - b.data[(y * W + x) * 4 + c]!)).toBeLessThanOrEqual(1);
  });
});

describe('the JS fallback', () => {
  const missing = createSharpKernels(async () => {
    throw new Error('no libvips binary on this platform');
  });

  it('answers every kernel from the JS reference when sharp cannot load', async () => {
    expect(await missing.resample!(base, 100, 80)).toEqual(await jsKernels.resample(base, 100, 80));
    expect(await missing.blur!(base, { method: 'box', radius: 4, wrapEdges: false })).toEqual(await jsKernels.blur(base, { method: 'box', radius: 4, wrapEdges: false }));
    expect(await missing.composite!(base, layer, null, composite())).toEqual(await jsKernels.composite(base, layer, null, composite()));
    expect(await missing.transform!(base, transform() as never)).toEqual(await jsKernels.transform(base, transform() as never));
  });

  it.skipIf(!sharp)('sends what libvips cannot match to the JS kernels: wrapped edges, masks, nearest, translucent bases', async () => {
    const wrapped = { method: 'box', radius: 6, wrapEdges: true };
    expect(await native.blur!(base, wrapped)).toEqual(await jsKernels.blur(base, wrapped));
    const nearest = transform({ filter: 'nearest' }) as never;
    expect(await native.transform!(base, nearest)).toEqual(await jsKernels.transform(base, nearest));
    expect(await native.composite!(base, layer, layer, composite())).toEqual(await jsKernels.composite(base, layer, layer, composite()));
    expect(await native.composite!(ramp, layer, null, composite())).toEqual(await jsKernels.composite(ramp, layer, null, composite()));
  });
});
