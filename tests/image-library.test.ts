/**
 * Round 3 (26 Nov) library nodes on Planar images, and the area-average
 * downscale: assertions that do not depend on a golden picture.
 */
import { describe, expect, it } from 'vitest';

import {
  curvesPlanar, curveTable, framePlanar, levelsFunction, levelsPlanar, maskPlanar, vignetteProps,
} from '../packages/runtime/src/builtins/image/library.js';
import { featherPlanar, invertPlanar, mergePlanar, splitPlanar } from '../packages/runtime/src/builtins/image/channels.js';
import { fileNameFor } from '../packages/runtime/src/builtins/image/libraryOut.js';
import { executeFolder } from '../packages/runtime/src/builtins/image/ops.js';
import { Planar, resample } from '../packages/runtime/src/builtins/image/planar.js';
import { vignetteBand } from "../packages/runtime/src/builtins/image/vignetteKernel.js";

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
    const input = solid(21, 21, 1, 1, 1).toPixels().data;
    const { data } = vignetteBand({ props: vignetteProps({ strength: 1, radius: 0.3, softness: 0.5, roundness: 0, center: [0.5, 0.5], color: [0, 0, 0, 1] }), width: 21, height: 21, y0: 0, y1: 21, input });
    expect(data[(10 * 21 + 10) * 4]).toBe(255);
    expect(data[0]).toBeLessThan(13);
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

describe('Split Channels', () => {
  it('gives each channel as an opaque grey image, luma by Rec. 709', () => {
    const parts = splitPlanar(solid(2, 2, 1, 0.5, 0, 0.25));
    expect(parts.red.channels[0]![0]).toBeCloseTo(1);
    expect(parts.green.channels[2]![0]).toBeCloseTo(0.5);
    expect(parts.blue.channels[1]![0]).toBeCloseTo(0);
    expect(parts.alpha.channels[0]![0]).toBeCloseTo(0.25);
    expect(parts.luma.channels[0]![0]).toBeCloseTo(0.2126 + 0.7152 * 0.5);
    for (const part of Object.values(parts)) expect(part.channels[3]![0]).toBe(1);
  });
  it('an opaque image has a white alpha channel', () => {
    expect(splitPlanar(solid(1, 1, 0, 0, 0)).alpha.channels[0]![0]).toBe(1);
  });
});

describe('Merge Channels', () => {
  const none = { red: null, green: null, blue: null, alpha: null };
  const props = { fill: [0.1, 0.2, 0.3, 0.4], fit: 'stretch' };
  it('with nothing wired it is the fill colour at 512 square', () => {
    const out = mergePlanar(null, none, props);
    expect([out.width, out.height]).toEqual([512, 512]);
    expect(out.channels[1]![0]).toBeCloseTo(0.2);
    expect(out.channels[3]![0]).toBeCloseTo(0.4);
  });
  it('a wired channel replaces that channel; the rest come from the base', () => {
    const out = mergePlanar(solid(3, 3, 0.9, 0.8, 0.7, 1), { ...none, green: solid(3, 3, 0.2, 0.2, 0.2) }, props);
    expect(out.channels[0]![0]).toBeCloseTo(0.9);
    expect(out.channels[1]![0]).toBeCloseTo(0.2);
    expect(out.channels[2]![0]).toBeCloseTo(0.7);
    expect(out.channels[3]![0]).toBeCloseTo(1);
  });
  it('an image wired into alpha cuts the base out by its brightness', () => {
    const matte = Planar.rgba(2, 1);
    matte.channels[0]!.set([1, 0]); matte.channels[1]!.set([1, 0]); matte.channels[2]!.set([1, 0]); matte.fill(3, 1);
    const out = mergePlanar(solid(2, 1, 0.5, 0.5, 0.5), { ...none, alpha: matte }, props);
    expect(out.channels[3]![0]).toBeCloseTo(1);
    expect(out.channels[3]![1]).toBeCloseTo(0);
    expect(out.channels[0]![1]).toBeCloseTo(0.5);
  });
  it('a channel of another size is fitted to the base size', () => {
    const out = mergePlanar(solid(8, 6, 0, 0, 0), { ...none, red: solid(4, 3, 1, 1, 1) }, props);
    expect([out.width, out.height]).toEqual([8, 6]);
    expect(out.channels[0]![0]).toBeCloseTo(1);
  });
});

describe('Invert', () => {
  const source = solid(1, 1, 0.2, 0.4, 0.6, 0.3);
  it('colour leaves alpha alone', () => {
    const out = invertPlanar(source, { channels: 'rgb' });
    expect(out.channels[0]![0]).toBeCloseTo(0.8);
    expect(out.channels[2]![0]).toBeCloseTo(0.4);
    expect(out.channels[3]![0]).toBeCloseTo(0.3);
  });
  it('alpha leaves colour alone, and both inverts all four', () => {
    const alpha = invertPlanar(source, { channels: 'alpha' });
    expect(alpha.channels[0]![0]).toBeCloseTo(0.2);
    expect(alpha.channels[3]![0]).toBeCloseTo(0.7);
    expect(invertPlanar(source, { channels: 'rgba' }).channels[3]![0]).toBeCloseTo(0.7);
  });
  it('twice is the original', () => {
    const twice = invertPlanar(invertPlanar(source, { channels: 'rgba' }), { channels: 'rgba' });
    expect(twice.channels[1]![0]).toBeCloseTo(0.4);
  });
});

describe('Feather', () => {
  const edge = (): Planar => {
    const image = solid(20, 1, 1, 0, 0, 0);
    for (let x = 10; x < 20; x++) image.channels[3]![x] = 1;
    return image;
  };
  it('alpha only softens the edge and keeps the colours', () => {
    const out = featherPlanar(edge(), { radius: 3, target: 'alpha' });
    const a = out.channels[3]!;
    expect(a[9]!).toBeGreaterThan(0.05);
    expect(a[9]!).toBeLessThan(0.5);
    expect(a[10]!).toBeGreaterThan(0.5);
    expect(out.channels[0]![5]).toBe(1);
    expect(out.channels[1]![5]).toBe(0);
  });
  it('the whole image blurs the colours too', () => {
    const out = featherPlanar(edge(), { radius: 3, target: 'image' });
    expect(out.channels[0]![0]).toBeCloseTo(1, 1);
    expect(out.channels[3]![9]).toBeGreaterThan(0.05);
  });
  it('radius 0 passes the image through', () => {
    expect(featherPlanar(edge(), { radius: 0, target: 'image' }).channels[3]![9]).toBe(0);
  });
});
