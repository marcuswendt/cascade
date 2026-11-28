/**
 * Per-node cost of the cascade.image.* pixel kernels at 2 MP, in ms per MP.
 * Load moves every absolute number, so each node is asserted as a RATIO to one
 * yardstick measured in the same process a moment earlier (the float round trip
 * fromPixels+toPixels of the same frame, the cost a float kernel always pays);
 * a ceiling is about 2.5 times the median ratio on an idle machine. Run in
 * `npm run verify -- --perf`, or: npx vitest run tests/performance/image-nodes.perf.test.ts
 * Also the 100 MP memory ratchet for the 8-bit kernels (no float planes).
 */
import type { ImagePixels } from '@cascade/contracts';
import { describe, expect, it } from 'vitest';

import { kernelsOf } from '../../packages/runtime/src/builtins/image/kernels.js';
import type { PixelKernels } from '../../packages/runtime/src/builtins/image/kernelTypes.js';
import { Planar } from '../../packages/runtime/src/builtins/image/planar.js';
import { createSharpKernels } from '../../src/cli/sharpKernels.js';
import { createWasmKernels } from '../../src/nodes/definition/wasmKernels.js';
import { loadVipsInNode } from '../wasmVipsNode.js';

const sharp = await import('sharp').then((module) => module.default).catch(() => null);
const W = 1600;
const H = 1250;
const MP = (W * H) / 1e6;

function frame(width: number, height: number, seed: number): ImagePixels {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i++) data[i] = i % 4 === 3 ? 255 : (Math.imul(i, (seed + 1) * 2654435761) >>> 11) & 255;
  return { width, height, data };
}

/** Median wall ms of `runs` runs after one warm-up. */
async function median(runs: number, fn: () => unknown): Promise<number> {
  await fn();
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    await fn();
    times.push(performance.now() - start);
  }
  return times.sort((a, b) => a - b)[Math.floor(times.length / 2)]!;
}

const curve = [[0, 0.05], [0.5, 0.6], [1, 1]];
const transform = { translate: [30, -20], rotation: 12, scale: [1.1, 1.1], uniformScale: true, pivot: 'center', customPivot: [0.5, 0.5], filter: 'bilinear', wrap: 'transparent' };
const composite = { outputResolution: 'input1', customResolution: [0, 0], fitMode: 'fill', place: [0, 0], placeScale: 1, blendMode: 'multiply', opacity: 0.7 };

/** name, ceiling as a multiple of the float round trip (JS kernels), the call. */
const NODES: [string, number, (k: PixelKernels, a: ImagePixels, b: ImagePixels) => Promise<unknown>][] = [
  ['Levels', 0.6, (k, a) => k.levels(a, { channel: 'rgb', inBlack: 0.1, inWhite: 0.9, gamma: 1.2, outBlack: 0, outWhite: 1 })],
  ['Curves', 0.6, (k, a) => k.curves(a, { master: curve, red: curve, green: [], blue: [] })],
  ['Invert', 0.6, (k, a) => k.invert(a, { channels: 'rgb' })],
  ['Crop 50%', 0.1, (k, a) => k.crop(a, { mode: 'rect', rect: [100, 100, 800, 625], size: [1, 1], focus: [0, 0] })],
  ['Resize 0.5', 4.5, (k, a) => k.resample(a, W / 2, H / 2)],
  ['Resize 1.5', 18, (k, a) => k.resample(a, W * 1.5, H * 1.5)],
  ['Transform', 9, (k, a) => k.transform(a, transform)],
  ['Composite multiply', 6, (k, a, b) => k.composite(a, b, null, composite)],
  ['Blur box r8', 24, (k, a) => k.blur(a, { method: 'box', radius: 8, wrapEdges: false })],
];

describe('image kernels, ms per MP at 2 MP', () => {
  const a = frame(W, H, 1);
  const b = frame(W, H, 2);

  // The JS reference, and the headless host's libvips kernels (same ceilings: they must never be slower than JS allows).
  const backends = [kernelsOf({} as never)];
  if (sharp) backends.push(kernelsOf({ kernels: createSharpKernels(async () => sharp) } as never));
  // The browser's wasm-vips kernels, on its node build (the same ceilings).
  backends.push(kernelsOf({ kernels: createWasmKernels(loadVipsInNode) } as never));
  for (const kernels of backends) {
    it(`${kernels.backend}: every node under its ratio ceiling`, async () => {
      const yardstick = await median(3, () => Planar.fromPixels(a).toPixels());
      const rows: string[] = [`BENCH yardstick float round trip ${(yardstick / MP).toFixed(1)} ms/MP`];
      const over: string[] = [];
      for (const [name, ceiling, run] of NODES) {
        const ms = await median(3, () => run(kernels, a, b));
        const ratio = ms / yardstick;
        rows.push(`BENCH ${kernels.backend.padEnd(9)} ${name.padEnd(20)} ${(ms / MP).toFixed(1).padStart(8)} ms/MP  x${ratio.toFixed(2)}`);
        if (ratio > ceiling) over.push(`${name} x${ratio.toFixed(2)} > x${ceiling}`);
      }
      process.stderr.write(`${rows.join('\n')}\n`);
      expect(over).toEqual([]);
    }, 120_000);
  }

  it('Levels is far cheaper than the float path it replaces', async () => {
    const js = kernelsOf({} as never);
    const props = { channel: 'rgb', inBlack: 0.1, inWhite: 0.9, gamma: 1.2, outBlack: 0, outWhite: 1 };
    const { levelsPlanar } = await import('../../packages/runtime/src/builtins/image/library.js');
    const table = await median(3, () => js.levels(a, props));
    const float = await median(3, () => levelsPlanar(Planar.fromPixels(a), props).toPixels());
    expect(table).toBeLessThan(float / 2);
  }, 60_000);
});

describe('100 MP memory', () => {
  it('Levels and Crop on 100 MP hold bytes, not float planes (peak well under 4 GB)', async () => {
    const width = 12500;
    const height = 8000;
    const source = { width, height, data: new Uint8ClampedArray(width * height * 4) };
    const before = process.resourceUsage().maxRSS;
    const levels = await kernelsOf({} as never).levels(source, { channel: 'rgb', inBlack: 0.1, inWhite: 0.9, gamma: 1.2, outBlack: 0, outWhite: 1 });
    // Source + result as bytes: 2 x 400 MB. A float round trip would be 40 bytes per pixel (4 GB).
    expect(process.memoryUsage().arrayBuffers).toBeLessThan(width * height * 4 * 2.5);
    expect(levels.data.length).toBe(source.data.length);
    const grown = (process.resourceUsage().maxRSS - before) * 1024;
    expect(grown).toBeLessThan(2 * 1024 ** 3);
    const crop = await kernelsOf({} as never).crop(source, { mode: 'rect', rect: [0, 0, width / 2, height / 2], size: [1, 1], focus: [0, 0] });
    expect(crop.width).toBe(width / 2);
  }, 120_000);
});
