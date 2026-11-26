/**
 * Round 3 (26 Nov) library nodes on Planar images, and the area-average
 * downscale: assertions that do not depend on a golden picture.
 */
import { describe, expect, it } from 'vitest';

import {
  curvesPlanar, curveTable, framePlanar, levelsFunction, levelsPlanar, maskPlanar, vignettePlanar,
} from '../packages/runtime/src/builtins/image/library.js';
import { fileNameFor } from '../packages/runtime/src/builtins/image/libraryOut.js';
import { executeFolder } from '../packages/runtime/src/builtins/image/ops.js';
import { Planar, resample } from '../packages/runtime/src/builtins/image/planar.js';

const solid = (w: number, h: number, r: number, g: number, b: number, a = 1) => Planar.solid(w, h, { r, g, b, a });

describe('area-average downscale', () => {
  it('a 1-pixel checker shrunk 4x is the mean grey everywhere, not aliased black or white', () => {
    const source = Planar.rgba(400, 300);
    for (let y = 0; y < 300; y++) for (let x = 0; x < 400; x++) {
      const v = (x + y) % 2;
      for (let c = 0; c < 3; c++) source.channels[c]![y * 400 + x] = v;
      source.channels[3]![y * 400 + x] = 1;
    }
    const small = resample(source, 100, 75);
    for (const v of small.channels[0]!) expect(v).toBeCloseTo(0.5, 5);
  });

  it('a non-integer reduction conserves the mean', () => {
    const source = Planar.rgba(130, 97);
    for (let i = 0; i < source.pixelCount; i++) {
      source.channels[0]![i] = (i * 7919 % 255) / 255;
      source.channels[3]![i] = 1;
    }
    const small = resample(source, 41, 29);
    const mean = (p: Planar) => p.channels[0]!.reduce((a, b) => a + b, 0) / p.pixelCount;
    expect(mean(small)).toBeCloseTo(mean(source), 2);
  });
});

describe('Levels', () => {
  it('maps black and white points and applies gamma', () => {
    const f = levelsFunction(0.2, 0.8, 1, 0, 1);
    expect(f(0.2)).toBeCloseTo(0);
    expect(f(0.8)).toBeCloseTo(1);
    expect(f(0.5)).toBeCloseTo(0.5);
    expect(levelsFunction(0, 1, 2, 0, 1)(0.25)).toBeCloseTo(0.5);
  });
  it('touches only the chosen channel and leaves alpha', () => {
    const out = levelsPlanar(solid(2, 2, 0.5, 0.5, 0.5, 0.4), { channel: 'r', inBlack: 0, inWhite: 0.5, gamma: 1, outBlack: 0, outWhite: 1 });
    expect(out.channels[0]![0]).toBeCloseTo(1);
    expect(out.channels[1]![0]).toBeCloseTo(0.5);
    expect(out.channels[3]![0]).toBeCloseTo(0.4);
  });
});

describe('Curves', () => {
  it('passes through its points and never overshoots them', () => {
    const table = curveTable([[0, 0], [0.5, 0.2], [1, 1]]);
    expect(table[0]).toBeCloseTo(0);
    expect(table[512]).toBeCloseTo(0.2, 2);
    expect(table[1023]).toBeCloseTo(1);
    for (let i = 1; i < table.length; i++) expect(table[i]!).toBeGreaterThanOrEqual(table[i - 1]! - 1e-6);
  });
  it('the identity curve changes nothing and a flipped blue inverts blue only', () => {
    const out = curvesPlanar(solid(1, 1, 0.3, 0.6, 0.9), { master: [[0, 0], [1, 1]], red: [[0, 0], [1, 1]], green: [[0, 0], [1, 1]], blue: [[0, 1], [1, 0]] });
    expect(out.channels[0]![0]).toBeCloseTo(0.3, 3);
    expect(out.channels[2]![0]).toBeCloseTo(0.1, 3);
  });
});

describe('Mask', () => {
  const base = { low: 0.2, high: 0.8, keyColor: [0, 1, 0, 1], tolerance: 0.25, softness: 0.1, shape: [0, 0, 1, 1], size: [10, 10], feather: 0, invert: false, cutout: false };
  it('luminance: white shows, black hides', () => {
    const bw = Planar.rgba(2, 1);
    bw.channels[0]!.set([1, 0]); bw.channels[1]!.set([1, 0]); bw.channels[2]!.set([1, 0]); bw.fill(3, 1);
    const mask = maskPlanar(bw, { ...base, mode: 'luminance' });
    expect(mask.channels[0]![0]).toBeCloseTo(1);
    expect(mask.channels[0]![1]).toBeCloseTo(0);
  });
  it('colour key removes the key colour and keeps others, as alpha with cutout', () => {
    const two = Planar.rgba(2, 1);
    two.channels[1]!.set([1, 0]); two.channels[0]!.set([0, 1]); two.fill(3, 1);
    const cut = maskPlanar(two, { ...base, mode: 'color-key', cutout: true });
    expect(cut.channels[3]![0]).toBeCloseTo(0);
    expect(cut.channels[3]![1]).toBeCloseTo(1);
  });
  it('a shape needs no image, antialiases the ellipse and inverts', () => {
    const ellipse = maskPlanar(null, { ...base, mode: 'ellipse', shape: [0.1, 0.1, 0.8, 0.8], size: [40, 40] });
    expect([ellipse.width, ellipse.height]).toEqual([40, 40]);
    expect(ellipse.channels[0]![20 * 40 + 20]).toBe(1);
    expect(ellipse.channels[0]![0]).toBe(0);
    const inverted = maskPlanar(null, { ...base, mode: 'rect', shape: [0, 0, 0.5, 1], size: [10, 4], invert: true });
    expect(inverted.channels[0]![0]).toBe(0);
    expect(inverted.channels[0]![9]).toBe(1);
  });
  it('luminance without an image says so', () => {
    expect(() => maskPlanar(null, { ...base, mode: 'luminance' })).toThrow(/needs an image/);
  });
});

describe('Vignette', () => {
  it('leaves the centre and darkens the corners', () => {
    const out = vignettePlanar(solid(21, 21, 1, 1, 1), { strength: 1, radius: 0.3, softness: 0.5, roundness: 0, center: [0.5, 0.5], color: [0, 0, 0, 1] });
    expect(out.channels[0]![10 * 21 + 10]).toBeCloseTo(1);
    expect(out.channels[0]![0]).toBeLessThan(0.05);
  });
});

describe('Frame', () => {
  const marks = { mat: 4, matColor: [1, 1, 1, 1], bleed: 3, cropMarks: true, markLength: 6, markOffset: 5, markWeight: 1, markColor: [0, 0, 0, 1], slugColor: [1, 1, 1, 1] };
  it('grows the canvas by mat, bleed and the slug, and keeps the image pixels', () => {
    const out = framePlanar(solid(20, 10, 1, 0, 0), marks);
    const slug = 5 + 6; // max(offset, bleed) + mark length
    expect([out.width, out.height]).toEqual([20 + 2 * (4 + 3 + slug), 10 + 2 * (4 + 3 + slug)]);
    const at = (x: number, y: number) => out.channels[0]![y * out.width + x]!;
    expect(at(slug + 3 + 4, slug + 3 + 4)).toBe(1);
    expect(out.channels[1]![(slug + 3 + 4) * out.width + slug + 3 + 4]).toBe(0);
  });
  it('without marks and bleed it is the image on a mat', () => {
    const out = framePlanar(solid(8, 8, 0, 1, 0), { ...marks, bleed: 0, cropMarks: false });
    expect([out.width, out.height]).toEqual([16, 16]);
  });
  it('draws a mark on the trim line, outside the bleed', () => {
    const out = framePlanar(solid(20, 10, 1, 0, 0), marks);
    const slug = 11;
    const trimLeft = slug + 3;
    // Top-left horizontal mark: row of the trim top, ending `gap` (5) left of the trim.
    const y = trimLeft;
    expect(out.channels[0]![y * out.width + trimLeft - 5 - 1]).toBe(0);
    expect(out.channels[1]![y * out.width + trimLeft - 5 - 1]).toBe(0);
  });
});

describe('Export Batch names', () => {
  it('fills {name}, {n} with padding and {format}', () => {
    expect(fileNameFor('{name}-{n:3}', 'shot', 7, 'jpg')).toBe('shot-007.jpg');
    expect(fileNameFor('p{n}.{format}', 'x', 12, 'png')).toBe('p12.png.png');
  });
  it('refuses folders in a pattern', () => {
    expect(() => fileNameFor('../{name}', 'a', 1, 'png')).toThrow(/file name, not a path/);
  });
});

describe('Folder extensions', () => {
  it('keeps only the listed file types, any case', async () => {
    let set: unknown;
    await executeFolder({
      props: { pattern: 'x/*', limit: 0, extensions: 'png, .JPG' },
      capabilities: { assets: { list: async () => ['x/a.png', 'x/b.tif', 'x/c.jpg', 'x/d.PNG'] } },
      outputs: { list: { set: (v: unknown) => (set = v) }, count: { set: () => {} } },
    } as never);
    expect(set).toEqual(['x/a.png', 'x/c.jpg', 'x/d.PNG']);
  });
});
