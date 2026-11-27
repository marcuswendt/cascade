import type { ImagePixels, NodeExecutionContext } from "@cascade/contracts";

import type { measureDefinition } from "./definitionsReview.js";
import { normalizeColor, readPixels } from "./io.js";

/**
 * `cascade.image.Measure`: numbers out of an image, so a check never needs a
 * script that decodes the PNG. `measurePixels` is the pure part (8-bit RGBA in,
 * a plain object out) and is what `cascade look` and the tests call; the node
 * reads its input and sets the outputs.
 */

export interface MeasureOptions {
  readonly foreground?: "auto" | "alpha" | "background";
  /** RGBA 0..1. */
  readonly background?: readonly number[];
  readonly tolerance?: number;
  readonly alphaThreshold?: number;
  readonly bins?: number;
  readonly profile?: "none" | "rows" | "columns";
  readonly band?: readonly number[];
  readonly edgeAxis?: "none" | "row" | "column";
  readonly edgeAt?: number;
  readonly edgeThreshold?: number;
}

interface ChannelStats {
  readonly mean: number;
  readonly std: number;
  readonly min: number;
  readonly max: number;
}

export interface Measurement {
  readonly size: [number, number];
  readonly channels: Record<"r" | "g" | "b" | "a" | "luma", ChannelStats>;
  readonly histogram?: { readonly bins: number; readonly r: number[]; readonly g: number[]; readonly b: number[]; readonly a: number[]; readonly luma: number[] };
  readonly foreground: { readonly mode: "alpha" | "background"; readonly count: number; readonly fraction: number; readonly bbox: number[] };
  readonly profile?: { readonly axis: "rows" | "columns"; readonly band: [number, number]; readonly mean: number[]; readonly foreground: number[] };
  readonly edges?: { readonly axis: "row" | "column"; readonly at: number; readonly positions: { position: number; step: number }[] };
}

const round = (value: number): number => Math.round(value * 1e6) / 1e6;
const MAX_EDGES = 256;

function lumaAt(data: Uint8ClampedArray, offset: number): number {
  return (0.2126 * data[offset]! + 0.7152 * data[offset + 1]! + 0.0722 * data[offset + 2]!) / 255;
}

export function measurePixels(pixels: ImagePixels, options: MeasureOptions = {}): Measurement {
  const { width, height, data } = pixels;
  const count = width * height;
  if (!(count > 0)) throw new Error("cascade.image.Measure: the image has no pixels");

  const sum = [0, 0, 0, 0, 0];
  const sumSquares = [0, 0, 0, 0, 0];
  const min = [255, 255, 255, 255, 1];
  const max = [0, 0, 0, 0, 0];
  const bins = Math.max(0, Math.round(options.bins ?? 16));
  const histogram = bins ? Array.from({ length: 5 }, () => new Array<number>(bins).fill(0)) : undefined;
  let translucent = false;
  const values = new Float64Array(5);
  for (let index = 0; index < count; index += 1) {
    const offset = index * 4;
    values[0] = data[offset]!;
    values[1] = data[offset + 1]!;
    values[2] = data[offset + 2]!;
    values[3] = data[offset + 3]!;
    values[4] = lumaAt(data, offset);
    if (values[3]! < 255) translucent = true;
    for (let channel = 0; channel < 5; channel += 1) {
      const value = values[channel]!;
      sum[channel]! += value;
      sumSquares[channel]! += value * value;
      if (value < min[channel]!) min[channel] = value;
      if (value > max[channel]!) max[channel] = value;
      if (histogram) {
        const unit = channel === 4 ? value : value / 255;
        histogram[channel]![Math.min(bins - 1, Math.floor(unit * bins))]! += 1;
      }
    }
  }
  const stats = (channel: number): ChannelStats => {
    const scale = channel === 4 ? 1 : 255;
    const mean = sum[channel]! / count / scale;
    const variance = Math.max(0, sumSquares[channel]! / count / (scale * scale) - mean * mean);
    return { mean: round(mean), std: round(Math.sqrt(variance)), min: round(min[channel]! / scale), max: round(max[channel]! / scale) };
  };

  // Foreground: what is there, as opposed to the paper or the transparent ground.
  const mode = options.foreground === "alpha" ? "alpha" : options.foreground === "background" ? "background" : translucent ? "alpha" : "background";
  const alphaCut = (options.alphaThreshold ?? 0.5) * 255;
  const background = normalizeColor(options.background ?? [1, 1, 1, 1]);
  const reference = [background.r * 255, background.g * 255, background.b * 255];
  const tolerance = (options.tolerance ?? 0.05) * 255;
  const isForeground = (offset: number): boolean => {
    if (mode === "alpha") return data[offset + 3]! > alphaCut;
    if (data[offset + 3]! === 0) return false;
    return Math.max(
      Math.abs(data[offset]! - reference[0]!),
      Math.abs(data[offset + 1]! - reference[1]!),
      Math.abs(data[offset + 2]! - reference[2]!),
    ) > tolerance;
  };
  let foreground = 0;
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!isForeground((y * width + x) * 4)) continue;
      foreground += 1;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }

  const result: {
    -readonly [K in keyof Measurement]: Measurement[K];
  } = {
    size: [width, height],
    channels: { r: stats(0), g: stats(1), b: stats(2), a: stats(3), luma: stats(4) },
    foreground: { mode, count: foreground, fraction: round(foreground / count), bbox: foreground ? [x0, y0, x1 + 1, y1 + 1] : [] },
  };
  if (histogram) result.histogram = { bins, r: histogram[0]!, g: histogram[1]!, b: histogram[2]!, a: histogram[3]!, luma: histogram[4]! };

  if (options.profile === "rows" || options.profile === "columns") {
    const rows = options.profile === "rows";
    const along = rows ? height : width;
    const across = rows ? width : height;
    const [from, to] = bandRange(options.band, across);
    const mean: number[] = [];
    const fraction: number[] = [];
    for (let line = 0; line < along; line += 1) {
      let lumaSum = 0;
      let hits = 0;
      for (let cross = from; cross < to; cross += 1) {
        const offset = (rows ? line * width + cross : cross * width + line) * 4;
        lumaSum += lumaAt(data, offset);
        if (isForeground(offset)) hits += 1;
      }
      const span = to - from;
      mean.push(round(lumaSum / span));
      fraction.push(round(hits / span));
    }
    result.profile = { axis: options.profile, band: [from, to], mean, foreground: fraction };
  }

  if (options.edgeAxis === "row" || options.edgeAxis === "column") {
    const row = options.edgeAxis === "row";
    const length = row ? width : height;
    const at = Math.min((row ? height : width) - 1, Math.max(0, Math.round((options.edgeAt ?? 0.5) * ((row ? height : width) - 1))));
    const threshold = options.edgeThreshold ?? 0.1;
    const positions: { position: number; step: number }[] = [];
    let previous = lumaAt(data, (row ? at * width : at) * 4);
    for (let step = 1; step < length; step += 1) {
      const current = lumaAt(data, (row ? at * width + step : step * width + at) * 4);
      // `position` is the first pixel after the step; a rising step goes brighter.
      if (Math.abs(current - previous) >= threshold && positions.length < MAX_EDGES) positions.push({ position: step, step: round(current - previous) });
      previous = current;
    }
    result.edges = { axis: options.edgeAxis, at, positions };
  }
  return result;
}

function bandRange(band: readonly number[] | undefined, length: number): [number, number] {
  const start = Math.min(1, Math.max(0, band?.[0] ?? 0));
  const end = Math.min(1, Math.max(0, band?.[1] ?? 1));
  const from = Math.min(length - 1, Math.floor(Math.min(start, end) * length));
  const to = Math.max(from + 1, Math.min(length, Math.ceil(Math.max(start, end) * length)));
  return [from, to];
}

export async function executeMeasure(context: NodeExecutionContext<typeof measureDefinition>): Promise<void> {
  const image = context.inputs.image as { path?: string } | undefined;
  if (!image?.path) throw new Error("cascade.image.Measure needs an image wired to `image`");
  const { props } = context;
  const measured = measurePixels(await readPixels(context, { path: image.path }), {
    foreground: props.foreground as MeasureOptions["foreground"],
    background: props.background as unknown as readonly number[],
    tolerance: props.tolerance,
    alphaThreshold: props.alphaThreshold,
    bins: props.bins,
    profile: props.profile as MeasureOptions["profile"],
    band: props.band as unknown as readonly number[],
    edgeAxis: props.edgeAxis as MeasureOptions["edgeAxis"],
    edgeAt: props.edgeAt,
    edgeThreshold: props.edgeThreshold,
  });
  context.outputs.bundle.set(measured as never);
  context.outputs.mean.set(measured.channels.luma.mean);
  context.outputs.area.set(measured.foreground.fraction);
  context.outputs.bbox.set(measured.foreground.bbox as never);
}
