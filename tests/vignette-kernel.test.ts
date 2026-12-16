/**
 * Round 11 lane C: Vignette as a band kernel and Mask bounded to its shape.
 * Both are held to the loops they replaced (copied here as the reference),
 * byte for byte, and to their guards: Vignette resolves to a worker kernel the
 * CLI build ships, and a shape Mask visits only its box.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { maskPlanar, rasterShape, shapeMaskPixels, vignetteKernel, vignetteProps } from '../packages/runtime/src/builtins/image/library.js';
import { normalizeColor } from '../packages/runtime/src/builtins/image/io.js';
import { Planar } from '../packages/runtime/src/builtins/image/planar.js';
import { vignetteBand } from '../packages/runtime/src/builtins/image/vignetteKernel.js';
import { runBandKernel, splitBands } from '../packages/runtime/src/kernels/pool.js';

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** The float Vignette loop before round 11 (library.ts vignettePlanar), verbatim. */
function oldVignette(source: Planar, props: { strength: number; radius: number; softness: number; roundness: number; center: number[]; color: unknown }): Planar {
  const smooth = (e0: number, e1: number, x: number) => { const t = clamp01((x - e0) / Math.max(1e-6, e1 - e0)); return t * t * (3 - 2 * t); };
  const result = source.toRGBA();
  const { width, height } = result;
  const [cx, cy] = props.center as [number, number];
  const tint = normalizeColor(props.color);
  const longest = Math.max(width, height);
  const kx = 1 + (width / longest - 1) * props.roundness;
  const ky = 1 + (height / longest - 1) * props.roundness;
  const dist = (nx: number, ny: number) => Math.hypot((nx - cx) * kx, (ny - cy) * ky);
  const farthest = Math.max(dist(0, 0), dist(1, 0), dist(0, 1), dist(1, 1), 1e-6);
  const [r, g, b] = result.channels as [Float32Array, Float32Array, Float32Array];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const d = dist((x + 0.5) / width, (y + 0.5) / height) / farthest;
    const k = smooth(props.radius, props.radius + props.softness, d) * props.strength;
    if (k <= 0) continue;
    const i = y * width + x;
    r[i] = r[i]! + (tint.r - r[i]!) * k; g[i] = g[i]! + (tint.g - g[i]!) * k; b[i] = b[i]! + (tint.b - b[i]!) * k;
  }
  return result;
}

/** The full-frame shape loops before round 11 (library.ts maskPlanar), verbatim. */
function oldShape(width: number, height: number, mode: string, shape: number[]): Float32Array {
  const span = (p: number, a: number, b: number) => Math.max(0, Math.min(p + 1, b) - Math.max(p, a));
  const data = new Float32Array(width * height);
  const [sx, sy, sw, sh] = shape as [number, number, number, number];
  const x0 = sx * width, y0 = sy * height, x1 = (sx + sw) * width, y1 = (sy + sh) * height;
  if (mode === 'rect') {
    for (let y = 0; y < height; y++) { const cy = span(y, y0, y1); for (let x = 0; x < width; x++) data[y * width + x] = cy * span(x, x0, x1); }
  } else {
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const rx = Math.max(1e-6, (x1 - x0) / 2), ry = Math.max(1e-6, (y1 - y0) / 2);
    const scale = (rx + ry) / 2;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data[y * width + x] = clamp01(0.5 + (1 - Math.hypot((x + 0.5 - cx) / rx, (y + 0.5 - cy) / ry)) * scale);
  }
  return data;
}

function noisePixels(width: number, height: number, seed: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  let s = seed >>> 0;
  for (let i = 0; i < data.length; i++) { s = (s * 1664525 + 1013904223) >>> 0; data[i] = s >>> 24; }
  return data;
}

const vignetteCases = [
  { strength: 0.5, radius: 0.6, softness: 0.5, roundness: 0, center: [0.5, 0.5], color: [0, 0, 0, 1] },
  { strength: 1, radius: 0.3, softness: 0.2, roundness: 1, center: [0.2, 0.7], color: [1, 0.4, 0.1, 1] },
  { strength: 0.8, radius: 0, softness: 0.01, roundness: 0.5, center: [0.5, 0.5], color: [255, 255, 255] },
  { strength: 0.37, radius: 1.2, softness: 1.5, roundness: 0.2, center: [1, 0], color: '#3080c0' },
  { strength: 0, radius: 0.5, softness: 0.5, roundness: 0, center: [0.5, 0.5], color: [0, 0, 0, 1] },
  { strength: -0.5, radius: 0.5, softness: 0.5, roundness: 0, center: [0.5, 0.5], color: [0, 0, 0, 1] },
  { strength: 0.5, radius: 0.5, softness: 0, roundness: 0, center: [0.5, 0.5], color: [0, 0, 0, 1] },
  { strength: 0.5, radius: Number.NaN, softness: 0.5, roundness: 0, center: [0.5, 0.5], color: [0, 0, 0, 1] },
];

describe('Vignette band kernel', () => {
  it('resolves to a worker kernel module the CLI build ships', () => {
    expect(vignetteKernel.name).toBe('vignetteBand');
    expect(vignetteKernel.run).toBe(vignetteBand);
    expect(vignetteKernel.module?.href).toMatch(/\/vignetteKernel\.js$/);
    expect(fs.readFileSync(path.resolve(__dirname, '../scripts/build-cli.mjs'), 'utf8')).toContain("vignetteKernel: 'packages/runtime/src/builtins/image/vignetteKernel.ts'");
  });

  it('gives the old float loop byte for byte, whole and banded', async () => {
    for (const [w, h] of [[97, 61], [64, 120], [1, 1]] as const) {
      const input = noisePixels(w, h, w * 31 + h);
      for (const props of vignetteCases) {
        const expected = oldVignette(Planar.fromPixels({ width: w, height: h, data: input }), props as never).toPixels().data;
        const p = vignetteProps(props as never);
        const whole = vignetteBand({ props: p, width: w, height: h, y0: 0, y1: h, input }).data;
        expect(Buffer.from(whole).equals(Buffer.from(expected))).toBe(true);
        const banded = new Uint8ClampedArray(w * h * 4);
        for (const [y0, y1] of splitBands(h, 5)) banded.set(vignetteBand({ props: p, width: w, height: h, y0, y1, input: input.subarray(y0 * w * 4, y1 * w * 4) }).data, y0 * w * 4);
        expect(Buffer.from(banded).equals(Buffer.from(expected))).toBe(true);
        const pooled = await runBandKernel({ kernel: { ...vignetteKernel, module: undefined }, props: p, width: w, height: h, input });
        expect(Buffer.from(pooled).equals(Buffer.from(expected))).toBe(true);
      }
    }
  });

  it('byte to float32 and back is the identity (the copied zone)', () => {
    for (let v = 0; v < 256; v++) expect((Math.fround(v * (1 / 255)) * 255 + 0.5) | 0).toBe(v);
  });
});

const maskBase = { mode: 'rect', low: 0.2, high: 0.8, keyColor: [0, 1, 0, 1], tolerance: 0.1, softness: 0.1, shape: [0, 0, 1, 1], size: [900, 600], feather: 0, invert: false, cutout: false };

describe('Mask bounded to its shape', () => {
  const shapes: [string, number[]][] = [
    ['rect', [0.305298, 0.433775, 0.007064, 0.13245]], ['ellipse', [0.3, 0.433775, 0.010596, 0.015894]],
    ['ellipse', [0.1, 0.4, 0.5, 0.002]], ['rect', [-0.1, 0.9, 0.3, 0.3]], ['ellipse', [0.95, -0.02, 0.2, 0.1]],
    ['rect', [0.5, 0.5, -0.1, 0.2]], ['ellipse', [0.2, 0.2, 0, 0]], ['rect', [0, 0, 1, 1]], ['ellipse', [0.25, 0.25, 0.5, 0.5]],
  ];

  it('visits only the shape box (plus its antialiasing margin)', () => {
    const plane = new Float32Array(900 * 600);
    const [left, top, right, bottom] = rasterShape(plane, 900, 600, { mode: 'rect', shape: shapes[0]![1] });
    expect((right - left) * (bottom - top)).toBeLessThan(0.002 * 900 * 600);
    const [sx, sy, sw, sh] = shapes[0]![1] as [number, number, number, number];
    expect([left, top, right, bottom]).toEqual([Math.floor(sx * 900), Math.floor(sy * 600), Math.ceil((sx + sw) * 900), Math.ceil((sy + sh) * 600)]);
    const ellipse = rasterShape(plane.fill(0), 900, 600, { mode: 'ellipse', shape: shapes[1]![1] });
    expect((ellipse[2] - ellipse[0]) * (ellipse[3] - ellipse[1])).toBeLessThan(200);
    // Nothing outside the box is ever written: a NaN-filled plane keeps its NaNs there.
    const sentinel = new Float32Array(900 * 600).fill(Number.NaN);
    const box = rasterShape(sentinel, 900, 600, { mode: 'ellipse', shape: shapes[1]![1] });
    let outside = 0;
    for (let y = 0; y < 600; y++) for (let x = 0; x < 900; x++) {
      const inside = x >= box[0] && x < box[2] && y >= box[1] && y < box[3];
      if (!inside && !Number.isNaN(sentinel[y * 900 + x])) outside++;
    }
    expect(outside).toBe(0);
  });

  it('draws the plane the full-frame loop drew, and the same 8-bit bytes', () => {
    for (const [w, h] of [[900, 600], [37, 23]] as const) for (const [mode, shape] of shapes) for (const invert of [false, true]) {
      const plane = new Float32Array(w * h);
      rasterShape(plane, w, h, { mode, shape });
      expect(Buffer.from(plane.buffer).equals(Buffer.from(oldShape(w, h, mode, shape).buffer))).toBe(true);
      const props = { ...maskBase, mode, shape, size: [w, h], invert };
      const expected = maskPlanar(null, props).toPixels().data;
      expect(Buffer.from(shapeMaskPixels(props)!.data).equals(Buffer.from(expected))).toBe(true);
    }
  });

  it('leaves feathered and image masks to the general path', () => {
    expect(shapeMaskPixels({ ...maskBase, feather: 2 })).toBeNull();
    expect(shapeMaskPixels({ ...maskBase, mode: 'luminance' })).toBeNull();
  });
});
