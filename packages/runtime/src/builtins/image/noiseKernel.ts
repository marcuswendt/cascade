import type { BandTask } from "../../kernels/types.js";

/**
 * The `cascade.image.Noise` pixel loop, as a band kernel (see
 * `kernels/pool.ts`): fractal 2D simplex noise for rows `y0..y1` of an image,
 * returned as 8-bit RGBA, grey on red, green and blue and opaque.
 *
 * The values are the old per-pixel loop's, byte for byte: simplex-noise 4.0.3's
 * `createNoise2D` and `buildPermutationTable` by Jonas Wagner (MIT), inlined
 * rather than depended on (the class `Noise` node loaded it from esm.sh at cook
 * time, so it could not run headless), seeded by the class node's LCG, summed
 * over octaves in float64, stored as a float32 grey and converted with the same
 * round-and-clamp as `Planar.toPixels`. `tests/noise-kernel.test.ts` holds it to
 * the original loop (`tests/fixtures/simplex2d.ts`, the unmodified library
 * functions) and to a hash. It is faster because the per-pixel work is one flat
 * loop: the octave frequencies are hoisted, the permutation and gradients are
 * typed tables read in place, and there is no closure call or allocation per sample.
 *
 * Copyright (c) 2024 Jonas Wagner. Permission is hereby granted, free of
 * charge, to any person obtaining a copy of this software and associated
 * documentation files (the "Software"), to deal in the Software without
 * restriction, including without limitation the rights to use, copy, modify,
 * merge, publish, distribute, sublicense, and/or sell copies of the Software,
 * and to permit persons whom the Software is furnished to do so, subject to
 * the following conditions: The above copyright notice and this permission
 * notice shall be included in all copies or substantial portions of the
 * Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.
 */

export interface NoiseProps {
  readonly seed: number;
  readonly scale: number;
  readonly iterations: number;
}

const SQRT3 = Math.sqrt(3.0);
const F2 = 0.5 * (SQRT3 - 1.0);
const G2 = (3.0 - SQRT3) / 6.0;

const GRAD2 = new Float64Array([1, 1, -1, 1, 1, -1, -1, -1, 1, 0, -1, 0, 1, 0, -1, 0, 0, 1, 0, -1, 0, 1, 0, -1]);

/** The doubled permutation of `simplex.ts`'s `buildPermutationTable`, drawn from the class node's LCG. */
function permutation(seed: number): Uint8Array {
  let rng = seed;
  const random = (): number => {
    rng = (rng * 9301 + 49297) % 233280;
    return rng / 233280;
  };
  const p = new Uint8Array(512);
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 0; i < 255; i++) {
    const r = i + ~~(random() * (256 - i));
    const aux = p[i]!;
    p[i] = p[r]!;
    p[r] = aux;
  }
  for (let i = 256; i < 512; i++) p[i] = p[i - 256]!;
  return p;
}

export function noiseBand(task: BandTask<NoiseProps>): { data: Uint8ClampedArray } {
  const { props, width, y0, y1 } = task;
  const perm = permutation(props.seed);
  const gx = new Float64Array(512);
  const gy = new Float64Array(512);
  for (let i = 0; i < 512; i++) {
    gx[i] = GRAD2[(perm[i]! % 12) * 2]!;
    gy[i] = GRAD2[(perm[i]! % 12) * 2 + 1]!;
  }
  const octaves = props.iterations;
  const frequency = new Float64Array(octaves);
  const amplitude = new Float64Array(octaves);
  let f = props.scale;
  let a = 1;
  let maxValue = 0;
  for (let o = 0; o < octaves; o++) {
    frequency[o] = f;
    amplitude[o] = a;
    maxValue += a;
    a *= 0.5;
    f *= 2;
  }
  const data = new Uint8ClampedArray((y1 - y0) * width * 4);
  let out = 0;
  for (let y = y0; y < y1; y++) {
    for (let px = 0; px < width; px++) {
      let value = 0;
      for (let o = 0; o < octaves; o++) {
        const freq = frequency[o]!;
        const x = px * freq;
        const yy = y * freq;
        let n0 = 0;
        let n1 = 0;
        let n2 = 0;
        const s = (x + yy) * F2;
        const i = Math.floor(x + s) | 0;
        const j = Math.floor(yy + s) | 0;
        const t = (i + j) * G2;
        const x0 = x - (i - t);
        const y0f = yy - (j - t);
        const i1 = x0 > y0f ? 1 : 0;
        const j1 = 1 - i1;
        const x1 = x0 - i1 + G2;
        const y1f = y0f - j1 + G2;
        const x2 = x0 - 1.0 + 2.0 * G2;
        const y2 = y0f - 1.0 + 2.0 * G2;
        const ii = i & 255;
        const jj = j & 255;
        let t0 = 0.5 - x0 * x0 - y0f * y0f;
        if (t0 >= 0) {
          const gi0 = ii + perm[jj]!;
          t0 *= t0;
          n0 = t0 * t0 * (gx[gi0]! * x0 + gy[gi0]! * y0f);
        }
        let t1 = 0.5 - x1 * x1 - y1f * y1f;
        if (t1 >= 0) {
          const gi1 = ii + i1 + perm[jj + j1]!;
          t1 *= t1;
          n1 = t1 * t1 * (gx[gi1]! * x1 + gy[gi1]! * y1f);
        }
        let t2 = 0.5 - x2 * x2 - y2 * y2;
        if (t2 >= 0) {
          const gi2 = ii + 1 + perm[jj + 1]!;
          t2 *= t2;
          n2 = t2 * t2 * (gx[gi2]! * x2 + gy[gi2]! * y2);
        }
        value += 70.0 * (n0 + n1 + n2) * amplitude[o]!;
      }
      // The float32 grey the old loop stored, then Planar.toPixels' round and clamp.
      let v = (Math.fround((value / maxValue + 1) * 0.5) * 255 + 0.5) | 0;
      v = v < 0 ? 0 : v > 255 ? 255 : v;
      data[out] = v;
      data[out + 1] = v;
      data[out + 2] = v;
      data[out + 3] = 255;
      out += 4;
    }
  }
  return { data };
}
