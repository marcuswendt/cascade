import type { ImagePixels, NodeExecutionContext } from "@cascade/contracts";

import type { diffDefinition } from "./definitionsReview.js";
import { writePixels, readPixels } from "./io.js";

/**
 * `cascade.image.Diff`: how far apart two images are, where, and which frames
 * of a run changed. `comparePixels` is pure (and what `cascade look` reuses);
 * the node reads its inputs and sets the outputs. Scores are computed on
 * 8-bit brightness (Rec. 709 luma) except the mean absolute difference, which
 * is over every colour channel and alpha.
 */

export interface DiffReport {
  readonly size: [number, number];
  /** Mean absolute difference over RGBA, 0..1. */
  readonly mae: number;
  readonly mse: number;
  /** dB; identical images give 100. */
  readonly psnr: number;
  /** Mean structural similarity of brightness over 8 x 8 windows, 0..1. */
  readonly ssim: number;
  /** Fraction of pixels whose brightness differs by more than the threshold. */
  readonly changedFraction: number;
}

const round = (value: number): number => Math.round(value * 1e6) / 1e6;
const PSNR_CAP = 100;

function lumaPlane(pixels: ImagePixels): Float64Array {
  const { width, height, data } = pixels;
  const plane = new Float64Array(width * height);
  for (let index = 0; index < plane.length; index += 1) {
    const offset = index * 4;
    plane[index] = 0.2126 * data[offset]! + 0.7152 * data[offset + 1]! + 0.0722 * data[offset + 2]!;
  }
  return plane;
}

/** Mean SSIM over 8 x 8 windows stepped by 4 (standard constants for an 8-bit range). */
function ssimOf(a: Float64Array, b: Float64Array, width: number, height: number): number {
  const window = 8;
  const step = 4;
  const c1 = (0.01 * 255) ** 2;
  const c2 = (0.03 * 255) ** 2;
  if (width < window || height < window) {
    // Smaller than one window: one window over the whole image.
    return windowSsim(a, b, width, 0, 0, width, height, c1, c2);
  }
  let total = 0;
  let windows = 0;
  for (let y = 0; y + window <= height; y += step) {
    for (let x = 0; x + window <= width; x += step) {
      total += windowSsim(a, b, width, x, y, window, window, c1, c2);
      windows += 1;
    }
  }
  return total / windows;
}

function windowSsim(a: Float64Array, b: Float64Array, stride: number, x0: number, y0: number, w: number, h: number, c1: number, c2: number): number {
  const n = w * h;
  let sa = 0;
  let sb = 0;
  for (let y = y0; y < y0 + h; y += 1) {
    for (let x = x0; x < x0 + w; x += 1) {
      sa += a[y * stride + x]!;
      sb += b[y * stride + x]!;
    }
  }
  const ma = sa / n;
  const mb = sb / n;
  let va = 0;
  let vb = 0;
  let cv = 0;
  for (let y = y0; y < y0 + h; y += 1) {
    for (let x = x0; x < x0 + w; x += 1) {
      const da = a[y * stride + x]! - ma;
      const db = b[y * stride + x]! - mb;
      va += da * da;
      vb += db * db;
      cv += da * db;
    }
  }
  va /= n;
  vb /= n;
  cv /= n;
  return ((2 * ma * mb + c1) * (2 * cv + c2)) / ((ma * ma + mb * mb + c1) * (va + vb + c2));
}

function assertSameSize(a: ImagePixels, b: ImagePixels): void {
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error(`cascade.image.Diff: the images are ${a.width}x${a.height} and ${b.width}x${b.height}; resize one with cascade.image.Resize first so they match`);
  }
}

export function comparePixels(a: ImagePixels, b: ImagePixels, threshold = 0.002): DiffReport {
  assertSameSize(a, b);
  const length = a.width * a.height * 4;
  let absolute = 0;
  let squared = 0;
  for (let index = 0; index < length; index += 1) {
    const difference = a.data[index]! - b.data[index]!;
    absolute += Math.abs(difference);
    squared += difference * difference;
  }
  const lumaA = lumaPlane(a);
  const lumaB = lumaPlane(b);
  let changed = 0;
  for (let index = 0; index < lumaA.length; index += 1) {
    if (Math.abs(lumaA[index]! - lumaB[index]!) / 255 > threshold) changed += 1;
  }
  const mse = squared / length;
  return {
    size: [a.width, a.height],
    mae: round(absolute / length / 255),
    mse: round(mse),
    psnr: mse === 0 ? PSNR_CAP : round(Math.min(PSNR_CAP, 10 * Math.log10((255 * 255) / mse))),
    ssim: round(ssimOf(lumaA, lumaB, a.width, a.height)),
    changedFraction: round(changed / lumaA.length),
  };
}

/** Black where the images agree, then red, yellow and white as they part. */
export function heatmapPixels(a: ImagePixels, b: ImagePixels, gain = 4): ImagePixels {
  assertSameSize(a, b);
  const data = new Uint8ClampedArray(a.width * a.height * 4);
  for (let index = 0; index < a.width * a.height; index += 1) {
    const offset = index * 4;
    const difference = Math.max(
      Math.abs(a.data[offset]! - b.data[offset]!),
      Math.abs(a.data[offset + 1]! - b.data[offset + 1]!),
      Math.abs(a.data[offset + 2]! - b.data[offset + 2]!),
      Math.abs(a.data[offset + 3]! - b.data[offset + 3]!),
    ) / 255;
    const level = Math.min(1, difference * gain) * 3;
    data[offset] = Math.round(Math.min(1, level) * 255);
    data[offset + 1] = Math.round(Math.min(1, Math.max(0, level - 1)) * 255);
    data[offset + 2] = Math.round(Math.min(1, Math.max(0, level - 2)) * 255);
    data[offset + 3] = 255;
  }
  return { width: a.width, height: a.height, data };
}

/** The 0-based indices of frames that differ from the frame before them, with how much. */
export function changedFrames(frames: readonly ImagePixels[], threshold: number): { indices: number[]; steps: { index: number; mae: number; ssim: number }[] } {
  const indices: number[] = [];
  const steps: { index: number; mae: number; ssim: number }[] = [];
  for (let index = 1; index < frames.length; index += 1) {
    const report = comparePixels(frames[index - 1]!, frames[index]!, threshold);
    steps.push({ index, mae: report.mae, ssim: report.ssim });
    if (report.mae > threshold) indices.push(index);
  }
  return { indices, steps };
}

export async function executeDiff(context: NodeExecutionContext<typeof diffDefinition>): Promise<void> {
  const { props } = context;
  const a = context.inputs.a as { path?: string } | undefined;
  const b = context.inputs.b as { path?: string } | undefined;
  const list = (context.inputs.list ?? []) as unknown[];
  const reference = (value: unknown): { path: string } | undefined => {
    if (typeof value === "string" && value) return { path: value };
    const path = (value as { path?: unknown } | null | undefined)?.path;
    return typeof path === "string" && path ? { path } : undefined;
  };

  if (a?.path && b?.path) {
    const first = await readPixels(context, { path: a.path });
    const second = await readPixels(context, { path: b.path });
    const report = comparePixels(first, second, props.threshold);
    context.outputs.report.set(report as never);
    context.outputs.score.set(props.metric === "psnr" ? report.psnr : props.metric === "ssim" ? report.ssim : report.mae);
    context.outputs.heatmap.set(await writePixels(context, heatmapPixels(first, second, props.gain), "heatmap"));
    context.outputs.changed.set([]);
    return;
  }
  const references = list.map(reference).filter((value): value is { path: string } => value !== undefined);
  if (references.length < 2) {
    throw new Error("cascade.image.Diff needs two images (wire a and b) or a list of at least two frames (wire a Folder's list)");
  }
  const frames: ImagePixels[] = [];
  for (const item of references) frames.push(await readPixels(context, item));
  const { indices, steps } = changedFrames(frames, props.threshold);
  const worst = steps.reduce((best, step) => (step.mae > best ? step.mae : best), 0);
  context.outputs.changed.set(indices as never);
  context.outputs.report.set({ frames: frames.length, changed: indices.length, steps, maxMae: worst } as never);
  context.outputs.score.set(worst);
}
