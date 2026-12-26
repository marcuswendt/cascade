import { describe, expect, it } from 'vitest';
import { NO_POINT, packLines, SEGMENT_WORDS } from '../packages/runtime/src/geometry/gpu/packLines';
import { cube, strokes, type V } from './fixtures/viewport-gpu-shapes';

const style = { stroke: [1, 1, 1, 1], strokeWidth: 2, pointRadius: 1.5, drawPoints: true } as const;
const white = 0xffffffff;
const none = NO_POINT;

function segments(geometry: Parameters<typeof packLines>[0], own: Parameters<typeof packLines>[1] = style) {
  const pack = packLines(geometry, own);
  if (!pack) return undefined;
  const widths = new Float32Array(pack.segments.buffer, pack.segments.byteOffset, pack.segments.length);
  return Array.from({ length: pack.segments.length / SEGMENT_WORDS }, (_, i) => {
    const at = i * SEGMENT_WORDS;
    return [...pack.segments.subarray(at, at + 5), widths[at + 5]!];
  });
}

const [a, b, c]: V[] = [[0, 0, 0], [1, 0, 0], [1, 1, 0]];

describe('lines packed for the graphics card', () => {
  it('gives each segment its neighbours on the path, and dots last', () => {
    expect(segments(strokes([{ points: [a!, b!, c!], width: 3 }], [[5, 5, 5]]))).toEqual([
      [none, 0, 1, 2, white, 3],
      [0, 1, 2, none, white, 3],
      [none, 3, 3, none, white, 3],
    ]);
  });

  it('closes a ring, but draws there and back once', () => {
    expect(segments(strokes([{ points: [a!, b!, c!], closed: true }]))).toEqual([
      [2, 0, 1, 2, white, 1],
      [0, 1, 2, 0, white, 1],
      [1, 2, 0, 1, white, 1],
    ]);
    expect(segments(strokes([{ points: [a!, b!], closed: true }]))).toEqual([[none, 0, 1, none, white, 1]]);
  });

  it('steps over points in the same place, and makes a dot of a path that never leaves', () => {
    expect(segments(strokes([{ points: [a!, a!, b!, b!, c!, c!] }]))).toEqual([
      [none, 0, 2, 4, white, 1],
      [0, 2, 4, none, white, 1],
    ]);
    expect(segments(strokes([{ points: [a!, a!] }]))).toEqual([[none, 0, 0, none, white, 1]]);
  });

  it('keeps the last width where one is zero, as a canvas does', () => {
    const paths = [4, 0, 1].map((width) => ({ points: [a!, b!], width }));
    expect(segments(strokes(paths))!.map((one) => one[5])).toEqual([4, 4, 1]);
  });

  it('leaves shaded faces out, and dots when not asked for', () => {
    expect(packLines(cube(), style)).toBeUndefined();
    expect(packLines(strokes([], [a!]), { ...style, drawPoints: false })).toBeUndefined();
  });

  it('packs a colour as canvas does, held to 0 and 1', () => {
    expect(segments(strokes([{ points: [a!, b!], colour: [1, 0.5, 2, 0] }]))![0]![4]).toBe(0x00ff80ff);
  });
});
