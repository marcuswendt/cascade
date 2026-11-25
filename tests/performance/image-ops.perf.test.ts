/**
 * Timings for the cascade.image.* pixel loops on agent-sized inputs.
 * Prints ms per op; asserts only that nothing is absurd, so it never flakes.
 * Run: npx vitest run tests/performance/image-ops.perf.test.ts
 */
import { describe, expect, it } from 'vitest';

import { blend, transformPlanar } from '../../packages/runtime/src/builtins/image/filters.js';
import { Planar, resample, resizeToFit } from '../../packages/runtime/src/builtins/image/planar.js';

function synthetic(width: number, height: number, seed: number): Planar {
  const p = Planar.rgba(width, height);
  for (let c = 0; c < 4; c++) {
    const ch = p.channels[c]!;
    for (let i = 0; i < ch.length; i++) ch[i] = c === 3 ? 1 : ((Math.imul(i, (seed + c + 1) * 2654435761) >>> 8) & 255) / 255;
  }
  return p;
}

function time<T>(label: string, runs: number, fn: () => T): T {
  fn();
  const start = performance.now();
  let result!: T;
  for (let i = 0; i < runs; i++) result = fn();
  const ms = (performance.now() - start) / runs;
  console.log(`BENCH ${label.padEnd(44)} ${ms.toFixed(1).padStart(8)} ms`);
  return result;
}

describe('image ops at agent sizes', () => {
  const big = synthetic(4000, 3000, 1);
  const frame = synthetic(1080, 1350, 2);
  const layer = synthetic(1080, 1350, 3);

  it('times the loops', () => {
    time('fromPixels+toPixels 4000x3000', 3, () => Planar.fromPixels(big.toPixels()));
    time('resample 4000x3000 -> 1080x810', 3, () => resample(big, 1080, 810));
    time('resizeToFit fill 4000x3000 -> 1080x1350', 3, () => resizeToFit(big, 1080, 1350, 'fill'));
    const tf = { translate: [60, -80], rotation: 12, scale: [1.25, 1.25], uniformScale: true, pivot: 'center', customPivot: [0.5, 0.5], filter: 'bilinear', wrap: 'transparent' };
    time('transform rotate+scale 1080x1350', 5, () => transformPlanar(frame, tf));
    time('transform rotate+scale 4000x3000', 2, () => transformPlanar(big, tf));
    time('blend multiply 1080x1350', 10, () => blend(frame, layer, 'multiply', 0.7));
    time('blend overlay 1080x1350', 10, () => blend(frame, layer, 'overlay', 0.7));
    const chain = (n: number) => {
      let acc = frame;
      for (let i = 0; i < n; i++) acc = blend(acc, layer, 'multiply', 0.7);
      return acc;
    };
    time('multiply chain N=20 at 1080x1350', 1, () => chain(20));
    time('multiply chain N=100 at 1080x1350', 1, () => chain(100));
    expect(chain(1).width).toBe(1080);
  }, 60_000);
});
