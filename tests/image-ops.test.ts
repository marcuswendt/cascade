/**
 * Composite alpha, Crop, Stack and Folder, on Planar images (no canvas needed).
 */
import { describe, expect, it } from 'vitest';

import { blend, maskCoverage } from '../packages/runtime/src/builtins/image/filters.js';
import { cropPlanar, executeFolder, StackAccumulator } from '../packages/runtime/src/builtins/image/ops.js';
import { Planar } from '../packages/runtime/src/builtins/image/planar.js';

function solid(width: number, height: number, r: number, g: number, b: number, a = 1): Planar {
  return Planar.solid(width, height, { r, g, b, a });
}

describe('Composite alpha is a source-over union', () => {
  it('keeps an opaque base opaque under a transparent layer (the Human First bug)', () => {
    const base = solid(4, 4, 0.8, 0.8, 0.8, 1);
    const layer = solid(4, 4, 0, 0, 0, 0); // a Text node's empty background
    const out = blend(base, layer, 'normal', 1);
    for (let i = 0; i < 16; i++) {
      expect(out.channels[3]![i]).toBe(1);
      expect(out.channels[0]![i]).toBeCloseTo(0.8, 6);
    }
  });

  it('multiplies an opaque layer onto an opaque ground exactly as before', () => {
    const out = blend(solid(2, 2, 0.5, 0.5, 0.5), solid(2, 2, 0.5, 1, 0.2), 'multiply', 1);
    expect(out.channels[0]![0]).toBeCloseTo(0.25, 6);
    expect(out.channels[3]![0]).toBe(1);
  });

  it('shows the layer\'s own colour over a transparent base', () => {
    const out = blend(solid(2, 2, 0, 0, 0, 0), solid(2, 2, 0.2, 0.4, 0.6, 1), 'multiply', 1);
    expect([out.channels[0]![0], out.channels[1]![0], out.channels[2]![0], out.channels[3]![0]]).toEqual([
      expect.closeTo(0.2, 6), expect.closeTo(0.4, 6), expect.closeTo(0.6, 6), 1,
    ]);
  });

  it('a mask limits where the layer lands', () => {
    const mask = Planar.rgba(2, 1);
    mask.channels[0]!.set([1, 0]); mask.channels[1]!.set([1, 0]); mask.channels[2]!.set([1, 0]); mask.channels[3]!.fill(1);
    const out = blend(solid(2, 1, 1, 1, 1), solid(2, 1, 0, 0, 0), 'normal', 1, maskCoverage(mask));
    expect(out.channels[0]![0]).toBeCloseTo(0, 6);
    expect(out.channels[0]![1]).toBeCloseTo(1, 6);
  });
});

describe('Crop', () => {
  const source = Planar.rgba(8, 4);
  for (let i = 0; i < 32; i++) {
    source.channels[0]![i] = (i % 8) / 8;
    source.channels[3]![i] = 1;
  }
  it('cuts a rectangle and leaves outside pixels transparent', () => {
    const out = cropPlanar(source, { mode: 'rect', rect: [6, 0, 4, 2], size: [1, 1], focus: [0, 0] });
    expect([out.width, out.height]).toEqual([4, 2]);
    expect(out.channels[0]![0]).toBeCloseTo(6 / 8, 6);
    expect(out.channels[3]![0]).toBe(1);
    expect(out.channels[3]![3]).toBe(0);
  });
  it('covers a size around a focus point', () => {
    const left = cropPlanar(source, { mode: 'cover', rect: [0, 0, 1, 1], size: [4, 4], focus: [0, 0.5] });
    const right = cropPlanar(source, { mode: 'cover', rect: [0, 0, 1, 1], size: [4, 4], focus: [1, 0.5] });
    expect([left.width, left.height]).toEqual([4, 4]);
    expect(left.channels[0]![0]!).toBeLessThan(right.channels[0]![0]!);
  });
});

describe('Stack', () => {
  const options = (mode: string) => ({ mode, opacity: 1, width: 2, height: 2, fitMode: 'fill' as const, background: [1, 1, 1, 1], step: [0, 0] });
  it('multiplies N layers in one pass', () => {
    const stack = new StackAccumulator(options('multiply'));
    for (let i = 0; i < 3; i++) stack.add(solid(2, 2, 0.5, 0.5, 0.5));
    expect(stack.result()!.channels[0]![0]).toBeCloseTo(0.125, 6);
  });
  it('averages for a long exposure and takes max and min', () => {
    const mean = new StackAccumulator(options('mean'));
    const max = new StackAccumulator(options('max'));
    const min = new StackAccumulator(options('min'));
    for (const v of [0.2, 0.4, 0.9]) for (const s of [mean, max, min]) s.add(solid(2, 2, v, v, v));
    expect(mean.result()!.channels[0]![0]).toBeCloseTo(0.5, 6);
    expect(max.result()!.channels[0]![0]).toBeCloseTo(0.9, 6);
    expect(min.result()!.channels[0]![0]).toBeCloseTo(0.2, 6);
  });
});

describe('Folder', () => {
  it('lists through the host and honours the limit', async () => {
    let set: unknown;
    let count: unknown;
    await executeFolder({
      props: { pattern: 'shots/*.jpg', limit: 2 },
      capabilities: { assets: { list: async () => ['shots/a.jpg', 'shots/b.jpg', 'shots/c.jpg'] } },
      outputs: { list: { set: (v: unknown) => (set = v) }, count: { set: (v: unknown) => (count = v) } },
    } as never);
    expect(set).toEqual(['shots/a.jpg', 'shots/b.jpg']);
    expect(count).toBe(2);
  });
});
