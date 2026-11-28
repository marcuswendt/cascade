/**
 * Shared by the libvips backends' tests (sharp-kernels.test.ts, wasm-kernels.test.ts):
 * a deterministic "photo" and the cases each backend is held to against the JS
 * reference kernels. Tolerance per case: the largest and the mean per-channel
 * difference (0-255) over the image, and the share of channel values more than
 * 2 levels off. Edge-only differences (Transform's antialiased border against
 * JS's hard cut) show in `max` and `share`, never in `mean`, which is why `max`
 * is not bounded for Transform.
 */
import { expect } from 'vitest';
import type { ImagePixels } from '../packages/contracts/src/index.js';
import { jsKernels } from '../packages/runtime/src/builtins/image/kernelsJs.js';

export const W = 320;
export const H = 240;

export function photo(seed: number, alpha: (x: number, y: number) => number = () => 255): ImagePixels {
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

export const base = photo(1);
export const layer = photo(7);
export const ramp = photo(7, (x) => Math.round((255 * x) / W));

export interface Diff { readonly max: number; readonly mean: number; readonly share: number }
export function diff(a: ImagePixels, b: ImagePixels): Diff {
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

export const transform = (over: object = {}) => ({
  translate: [30, -20], rotation: 12, scale: [1.1, 1.1], uniformScale: true, pivot: 'center', customPivot: [0.5, 0.5],
  filter: 'bilinear', wrap: 'transparent', ...over,
});
export const composite = (over: object = {}) => ({
  outputResolution: 'input1', customResolution: [0, 0], fitMode: 'fill', place: [0, 0], placeScale: 1, blendMode: 'multiply', opacity: 0.7, ...over,
});

/** name, tolerance { max (null: edge pixels, unbounded), mean, share }, the call on either backend. */
export type Kernels = typeof jsKernels;
export const CASES: ReadonlyArray<readonly [string, { max: number | null; mean: number; share: number }, (k: Kernels) => Promise<ImagePixels>]> = [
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
