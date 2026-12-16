import type { BandResult, BandTask } from "../../kernels/types.js";

/**
 * The `cascade.image.Vignette` pixel loop, as a band kernel (see
 * `kernels/pool.ts`): 8-bit RGBA rows in, 8-bit RGBA rows out.
 *
 * The bytes are the float loop's, the one that decoded to a `Planar`, cloned
 * it, mixed toward the tint and rounded back with `Planar.toPixels`: a channel
 * is the float32 of `byte / 255`, the mix is done in float64 and stored as
 * float32, then rounded and clamped. Each pixel falls in one of three zones by
 * its squared distance, tested with a margin so a pixel on a boundary always
 * takes the exact path: inside the radius nothing changes (the bytes are
 * copied; byte to float32 and back is the identity), past radius + softness the
 * mix weight is exactly `strength` (a 256-entry table per channel), and in
 * between the weight is computed as before, `Math.hypot` and all. Props that
 * are not finite take the exact path everywhere. `tests/vignette-kernel.test.ts`
 * holds it to the old loop.
 */

export interface VignetteProps {
  readonly strength: number;
  readonly radius: number;
  readonly softness: number;
  readonly roundness: number;
  readonly cx: number;
  readonly cy: number;
  /** The tint as 0..1 floats, r, g, b (from `normalizeColor`). */
  readonly tint: readonly [number, number, number];
}

const INV255 = 1 / 255;
const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

/** The old loop's channel step: the float32 byte mixed toward `tint` by `k`, stored as float32, rounded and clamped. */
function mix(byte: number, tint: number, k: number): number {
  const value = Math.fround(byte * INV255);
  const v = (Math.fround(value + (tint - value) * k) * 255 + 0.5) | 0;
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

export function vignetteBand(task: BandTask<VignetteProps>): BandResult {
  const { props, width, height, y0, y1 } = task;
  const input = task.input!;
  const { strength, radius, softness, roundness, cx, cy } = props;
  const [tr, tg, tb] = props.tint;
  const longest = Math.max(width, height);
  // Distance from the centre in the unit where the image is a square (roundness 0) or a circle (1).
  const kx = 1 + (width / longest - 1) * roundness;
  const ky = 1 + (height / longest - 1) * roundness;
  const dist = (nx: number, ny: number): number => Math.hypot((nx - cx) * kx, (ny - cy) * ky);
  const farthest = Math.max(dist(0, 0), dist(1, 0), dist(0, 1), dist(1, 1), 1e-6);
  const edge1 = radius + softness;
  const span = Math.max(1e-6, edge1 - radius);
  const out = new Uint8ClampedArray(input.length);
  const finite = [strength, radius, softness, roundness, cx, cy, tr, tg, tb, farthest].every(Number.isFinite);
  if (finite && strength <= 0) {
    out.set(input);
    return { data: out };
  }
  // Squared pixel-distance bounds of the two flat zones (a margin of 1e-9, far above rounding, keeps boundaries exact).
  const inner = finite && radius > 0 ? (radius * farthest) ** 2 * (1 - 1e-9) : -1;
  const outer = finite && radius >= 0 && edge1 - radius >= 1e-6 ? (edge1 * farthest) ** 2 * (1 + 1e-9) : Infinity;
  const lut = new Uint8Array(768);
  if (outer !== Infinity) {
    for (let v = 0; v < 256; v++) {
      lut[v] = mix(v, tr, strength);
      lut[256 + v] = mix(v, tg, strength);
      lut[512 + v] = mix(v, tb, strength);
    }
  }
  const ax = new Float64Array(width);
  for (let x = 0; x < width; x++) ax[x] = ((x + 0.5) / width - cx) * kx;
  let o = 0;
  for (let y = y0; y < y1; y++) {
    const by = ((y + 0.5) / height - cy) * ky;
    const by2 = by * by;
    for (let x = 0; x < width; x++, o += 4) {
      const a = ax[x]!;
      const d2 = a * a + by2;
      const r = input[o]!, g = input[o + 1]!, b = input[o + 2]!;
      out[o + 3] = input[o + 3]!;
      if (d2 < inner) {
        out[o] = r; out[o + 1] = g; out[o + 2] = b;
        continue;
      }
      if (d2 > outer) {
        out[o] = lut[r]!; out[o + 1] = lut[256 + g]!; out[o + 2] = lut[512 + b]!;
        continue;
      }
      const t = clamp01((Math.hypot(a, by) / farthest - radius) / span);
      const k = t * t * (3 - 2 * t) * strength;
      if (k <= 0) {
        out[o] = r; out[o + 1] = g; out[o + 2] = b;
        continue;
      }
      out[o] = mix(r, tr, k);
      out[o + 1] = mix(g, tg, k);
      out[o + 2] = mix(b, tb, k);
    }
  }
  return { data: out };
}
