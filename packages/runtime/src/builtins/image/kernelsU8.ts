import type { ImagePixels } from "@cascade/contracts";

import type { CropProps, CurvesProps, LevelsProps } from "./kernelTypes.js";
import { curveTable, levelsFunction, lookup } from "./library.js";

/**
 * 8-bit paths with the output of the float ones: a point operation on 8-bit
 * input has 256 possible inputs, so the table is built with the same function
 * on the same float32 values the `Planar` round trip would see (1/255 in,
 * float32 store, round-and-clamp out) and applied to the bytes directly.
 */

const INV255 = 1 / 255;

/** The 256 outputs of a float function, as the float round trip would write them. */
function tableOf(fn: (value: number) => number): Uint8Array {
  const table = new Uint8Array(256);
  for (let v = 0; v < 256; v++) {
    const q = (Math.fround(fn(Math.fround(v * INV255))) * 255 + 0.5) | 0;
    table[v] = q < 0 ? 0 : q > 255 ? 255 : q;
  }
  return table;
}

/** A copy with a table per channel (null leaves a channel as it is). */
function applyTables(source: ImagePixels, tables: readonly (Uint8Array | null)[]): ImagePixels {
  const data = new Uint8ClampedArray(source.data);
  // One pass over the pixels (not one strided pass per channel); a channel without a table keeps its byte.
  const [t0, t1, t2, t3] = [0, 1, 2, 3].map((c) => tables[c] ?? null);
  const length = data.length;
  if (t3) for (let i = 0; i < length; i += 4) { data[i] = t0 ? t0[data[i]!]! : data[i]!; data[i + 1] = t1 ? t1[data[i + 1]!]! : data[i + 1]!; data[i + 2] = t2 ? t2[data[i + 2]!]! : data[i + 2]!; data[i + 3] = t3[data[i + 3]!]!; }
  else if (t0 && t1 && t2) for (let i = 0; i < length; i += 4) { data[i] = t0[data[i]!]!; data[i + 1] = t1[data[i + 1]!]!; data[i + 2] = t2[data[i + 2]!]!; }
  else for (let c = 0; c < 3; c++) { const table = tables[c]; if (table) for (let i = c; i < length; i += 4) data[i] = table[data[i]!]!; }
  return { width: source.width, height: source.height, data };
}

/** One table per channel (r, g, b, a); null leaves a channel as it is. Shared with the GPU run backend, which does the same lookup. */
export type ChannelTables = readonly (Uint8Array | null)[];

export function levelsTables(props: LevelsProps): ChannelTables {
  const table = tableOf(levelsFunction(props.inBlack, props.inWhite, props.gamma, props.outBlack, props.outWhite));
  const all = !["r", "g", "b"].includes(props.channel);
  return ["r", "g", "b"].map((name) => (all || props.channel === name ? table : null));
}

export function curvesTables(props: CurvesProps): ChannelTables {
  const master = curveTable(props.master);
  const own = [props.red, props.green, props.blue].map((curve) => curveTable(curve));
  return own.map((table) => tableOf((value) => lookup(master, lookup(table, value))));
}

export function invertTables(props: { readonly channels: string }): ChannelTables {
  const table = tableOf((value) => 1 - value);
  const rgb = props.channels !== "alpha";
  return [rgb ? table : null, rgb ? table : null, rgb ? table : null, props.channels === "alpha" || props.channels === "rgba" ? table : null];
}

export const levelsU8 = (source: ImagePixels, props: LevelsProps): ImagePixels => applyTables(source, levelsTables(props));
export const curvesU8 = (source: ImagePixels, props: CurvesProps): ImagePixels => applyTables(source, curvesTables(props));
export const invertU8 = (source: ImagePixels, props: { readonly channels: string }): ImagePixels => applyTables(source, invertTables(props));

/** A rectangle by rows; null for the modes that resample (cover, rotate), which stay on the float path. */
export function cropU8(source: ImagePixels, props: CropProps): ImagePixels | null {
  if (props.rotate || props.mode === "cover") return null;
  const rect = props.mode === "rect" && props.units === "fraction"
    ? [props.rect[0]! * source.width, props.rect[1]! * source.height, props.rect[2]! * source.width, props.rect[3]! * source.height]
    : props.rect;
  const [rx, ry, rw, rh] = rect.map(Math.round) as [number, number, number, number];
  const width = Math.max(1, rw);
  const height = Math.max(1, rh);
  const data = new Uint8ClampedArray(width * height * 4);
  const left = Math.max(0, rx);
  const right = Math.min(source.width, rx + width);
  if (right > left) {
    for (let y = 0; y < height; y++) {
      const sy = ry + y;
      if (sy < 0 || sy >= source.height) continue;
      data.set(source.data.subarray((sy * source.width + left) * 4, (sy * source.width + right) * 4), (y * width + left - rx) * 4);
    }
  }
  return { width, height, data };
}
