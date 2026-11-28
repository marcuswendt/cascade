import { describe, expect, it } from 'vitest';
import { invertPlanar } from '../packages/runtime/src/builtins/image/channels.js';
import { cropU8, curvesU8, invertU8, levelsU8 } from '../packages/runtime/src/builtins/image/kernelsU8.js';
import { curvesPlanar, levelsPlanar } from '../packages/runtime/src/builtins/image/library.js';
import { cropPlanar } from '../packages/runtime/src/builtins/image/ops.js';
import { Planar } from '../packages/runtime/src/builtins/image/planar.js';

// Every 8-bit path must equal the float path it replaces, byte for byte.

function noise(width: number, height: number) {
  const data = new Uint8ClampedArray(width * height * 4);
  let seed = 12345;
  for (let i = 0; i < data.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    data[i] = seed >> 8;
  }
  // Every byte value appears in every channel.
  for (let v = 0; v < 256; v++) for (let c = 0; c < 4; c++) data[v * 4 + c] = v;
  return { width, height, data };
}

const same = (a: { data: Uint8ClampedArray }, b: { data: Uint8ClampedArray }) => expect(Buffer.from(a.data).equals(Buffer.from(b.data))).toBe(true);
const source = noise(37, 29);
const via = (operation: (image: Planar) => Planar) => operation(Planar.fromPixels(source)).toPixels();

describe('8-bit image paths equal the float paths', () => {
  it.each(['rgb', 'r', 'g', 'b'])('Levels %s', (channel) => {
    for (const props of [
      { channel, inBlack: 0.1, inWhite: 0.9, gamma: 1.3, outBlack: 0.05, outWhite: 0.95 },
      { channel, inBlack: 0.4, inWhite: 0.45, gamma: 0.3, outBlack: 1, outWhite: 0 },
    ]) same(levelsU8(source, props), via((image) => levelsPlanar(image, props)));
  });

  it('Curves', () => {
    const props = { master: [[0, 0.1], [0.4, 0.3], [1, 1]], red: [[0, 0], [0.5, 0.7], [1, 1]], green: [], blue: [[0, 1], [1, 0]] };
    same(curvesU8(source, props), via((image) => curvesPlanar(image, props)));
  });

  it.each(['rgb', 'rgba', 'alpha'])('Invert %s', (channels) => same(invertU8(source, { channels }), via((image) => invertPlanar(image, { channels }))));

  it.each([
    { mode: 'rect', rect: [3, 4, 20, 10], units: 'px' },
    { mode: 'rect', rect: [-5, -3, 20, 10], units: 'px' },
    { mode: 'rect', rect: [30, 20, 20, 20], units: 'px' },
    { mode: 'rect', rect: [0.25, 0.5, 0.5, 0.5], units: 'fraction' },
    { mode: 'rect', rect: [60, 60, 4, 4], units: 'px' },
  ])('Crop %j', (rectProps) => {
    const props = { ...rectProps, size: [1, 1], focus: [0, 0] };
    const expected = cropPlanar(Planar.fromPixels(source), props).toPixels();
    const actual = cropU8(source, props)!;
    expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
    same(actual, expected);
  });

  it('Crop leaves cover and rotate to the float path', () => {
    expect(cropU8(source, { mode: 'cover', rect: [0, 0, 1, 1], size: [4, 4], focus: [0, 0] })).toBeNull();
    expect(cropU8(source, { mode: 'rect', rect: [0, 0, 8, 8], size: [1, 1], focus: [0, 0], rotate: 5 })).toBeNull();
  });
});
