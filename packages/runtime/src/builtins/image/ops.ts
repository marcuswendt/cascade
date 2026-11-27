import type { NodeExecutionContext } from "@cascade/contracts";

import type { cropDefinition, folderDefinition, stackDefinition } from "./definitions.js";
import { blend, transformPlanar } from "./filters.js";
import { imageReference, normalizeColor, output, readPlanar } from "./io.js";
import { Planar, resizeToFit, type FitMode } from "./planar.js";

/**
 * `cascade.image.Crop`, `Stack` and `Folder`: the editing verbs an agent
 * reaches for when it builds a storyboard or a contact sheet by graph —
 * cut a rectangle or a cover crop, combine N images in one pass, and load a
 * whole folder without one File node each.
 */

// ---------------------------------------------------------------- Crop

/** Average k×k blocks, so a big photo shrunk to a frame is not point-sampled. */
function boxReduce(source: Planar, k: number): Planar {
  if (k < 2) return source;
  const width = Math.floor(source.width / k);
  const height = Math.floor(source.height / k);
  const result = Planar.rgba(width, height);
  const inv = 1 / (k * k);
  for (let c = 0; c < Math.min(source.channelCount, 4); c++) {
    const src = source.channels[c]!;
    const dst = result.channels[c]!;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let sum = 0;
        for (let dy = 0; dy < k; dy++) {
          const row = (y * k + dy) * source.width + x * k;
          for (let dx = 0; dx < k; dx++) sum += src[row + dx]!;
        }
        dst[y * width + x] = sum * inv;
      }
    }
  }
  if (source.channelCount < 4) result.fill(3, 1);
  return result;
}

/** The region of a source, bilinear to a size; shrinks by blocks first when it is much bigger. */
function resampleRegion(source: Planar, x0: number, y0: number, rw: number, rh: number, tw: number, th: number): Planar {
  const k = Math.floor(Math.min(rw / tw, rh / th));
  let working = source;
  let rx = x0, ry = y0, rWidth = rw, rHeight = rh;
  if (k >= 2) {
    // Reduce only the region, so a crop of a huge image does not reduce all of it.
    const left = Math.max(0, Math.floor(x0));
    const top = Math.max(0, Math.floor(y0));
    const right = Math.min(source.width, Math.ceil(x0 + rw));
    const bottom = Math.min(source.height, Math.ceil(y0 + rh));
    const part = Planar.rgba(right - left, bottom - top);
    for (let c = 0; c < Math.min(source.channelCount, 4); c++) {
      for (let y = top; y < bottom; y++) {
        part.channels[c]!.set(source.channels[c]!.subarray(y * source.width + left, y * source.width + right), (y - top) * part.width);
      }
    }
    if (source.channelCount < 4) part.fill(3, 1);
    working = boxReduce(part, k);
    rx = (x0 - left) / k;
    ry = (y0 - top) / k;
    rWidth = rw / k;
    rHeight = rh / k;
  }
  const result = Planar.rgba(tw, th);
  const sx = rWidth / tw;
  const sy = rHeight / th;
  for (let c = 0; c < Math.min(working.channelCount, 4); c++) {
    const dst = result.channels[c]!;
    for (let y = 0; y < th; y++) {
      for (let x = 0; x < tw; x++) dst[y * tw + x] = working.sample(rx + (x + 0.5) * sx - 0.5, ry + (y + 0.5) * sy - 0.5, c);
    }
  }
  if (working.channelCount < 4) result.fill(3, 1);
  return result;
}

export function cropPlanar(
  source: Planar,
  props: {
    readonly mode: string; readonly rect: readonly number[]; readonly size: readonly number[]; readonly focus: readonly number[];
    readonly units?: string; readonly rotate?: number;
  },
): Planar {
  // Straighten first, about the centre at the frame's own size; the corners it exposes mirror the edge.
  if (props.rotate) {
    source = transformPlanar(source, {
      translate: [0, 0], rotation: props.rotate, scale: [1, 1], uniformScale: true,
      pivot: "center", customPivot: [0.5, 0.5], filter: "bilinear", wrap: "mirror",
    });
  }
  if (props.mode === "rect" && props.units === "fraction") {
    const [fx, fy, fw, fh] = props.rect as [number, number, number, number];
    return cropPlanar(source, { ...props, units: "px", rotate: 0, rect: [fx * source.width, fy * source.height, fw * source.width, fh * source.height] });
  }
  if (props.mode === "cover") {
    const [tw, th] = props.size as [number, number];
    const scale = Math.max(tw / source.width, th / source.height);
    const rw = tw / scale;
    const rh = th / scale;
    const x0 = (source.width - rw) * props.focus[0]!;
    const y0 = (source.height - rh) * props.focus[1]!;
    return resampleRegion(source, x0, y0, rw, rh, tw, th);
  }
  const [rx, ry, rw, rh] = props.rect.map(Math.round) as [number, number, number, number];
  const width = Math.max(1, rw);
  const height = Math.max(1, rh);
  const result = Planar.rgba(width, height);
  const left = Math.max(0, rx);
  const right = Math.min(source.width, rx + width);
  if (right > left) {
    for (let y = 0; y < height; y++) {
      const sy = ry + y;
      if (sy < 0 || sy >= source.height) continue;
      for (let c = 0; c < Math.min(source.channelCount, 4); c++) {
        result.channels[c]!.set(source.channels[c]!.subarray(sy * source.width + left, sy * source.width + right), y * width + (left - rx));
      }
      if (source.channelCount < 4) result.channels[3]!.fill(1, y * width + (left - rx), y * width + (right - rx));
    }
  }
  return result;
}

export async function executeCrop(context: NodeExecutionContext<typeof cropDefinition>): Promise<void> {
  const source = await readPlanar(context, context.inputs.image);
  if (!source) return;
  await output(context, cropPlanar(source, context.props));
}

// ---------------------------------------------------------------- Stack

const EXPOSURE = new Set(["mean", "max", "min", "sum"]);

export interface StackOptions {
  readonly mode: string;
  readonly opacity: number;
  readonly width: number;
  readonly height: number;
  readonly fitMode: FitMode;
  readonly background: readonly number[];
  readonly step: readonly number[];
}

/** Folds layers into one image a layer at a time, so 300 inputs hold two images, not 300. */
export class StackAccumulator {
  private acc: Planar | null = null;
  private count = 0;
  constructor(private readonly options: StackOptions) {}

  add(layer: Planar): void {
    const { mode, width, height, step } = this.options;
    let fitted = layer.width === width && layer.height === height ? layer : resizeToFit(layer, width, height, this.options.fitMode);
    const index = this.count;
    if (index > 0 && (step[0] !== 0 || step[1] !== 0)) {
      fitted = transformPlanar(fitted, {
        translate: [step[0]! * index, step[1]! * index], rotation: 0, scale: [1, 1], uniformScale: true,
        pivot: "center", customPivot: [0.5, 0.5], filter: "bilinear", wrap: EXPOSURE.has(mode) ? "clamp" : "transparent",
      });
    }
    this.count++;
    if (EXPOSURE.has(mode)) {
      if (!this.acc) {
        this.acc = Planar.rgba(width, height);
        this.acc.fill(3, 1);
        for (let c = 0; c < 3; c++) this.acc.channels[c]!.set(fitted.channels[Math.min(c, fitted.channelCount - 1)]!);
        return;
      }
      for (let c = 0; c < 3; c++) {
        const a = this.acc.channels[c]!;
        const l = fitted.channels[Math.min(c, fitted.channelCount - 1)]!;
        if (mode === "max") for (let i = 0; i < a.length; i++) { if (l[i]! > a[i]!) a[i] = l[i]!; }
        else if (mode === "min") for (let i = 0; i < a.length; i++) { if (l[i]! < a[i]!) a[i] = l[i]!; }
        else for (let i = 0; i < a.length; i++) a[i]! += l[i]!;
      }
      return;
    }
    if (!this.acc) {
      const color = normalizeColor(this.options.background);
      this.acc = Planar.solid(width, height, color);
    }
    this.acc = blend(this.acc, fitted, mode, this.options.opacity);
  }

  result(): Planar | null {
    if (!this.acc) return null;
    if (this.options.mode === "mean" || this.options.mode === "sum") {
      const factor = this.options.mode === "mean" ? 1 / this.count : 1;
      for (let c = 0; c < 3; c++) {
        const a = this.acc.channels[c]!;
        for (let i = 0; i < a.length; i++) a[i] = Math.min(1, a[i]! * factor);
      }
    }
    return this.acc;
  }
}

export async function executeStack(context: NodeExecutionContext<typeof stackDefinition>): Promise<void> {
  const { props } = context;
  const references = [...context.inputs.images, ...(context.inputs.list ?? [])]
    .map(imageReference)
    .filter((reference): reference is { path: string } => reference !== null);
  let accumulator: StackAccumulator | null = null;
  for (const reference of references) {
    const layer = await readPlanar(context, reference);
    if (!layer) continue;
    if (!accumulator) {
      const [w, h] = props.size as [number, number];
      accumulator = new StackAccumulator({
        mode: props.mode,
        opacity: props.opacity,
        width: w > 0 ? w : layer.width,
        height: h > 0 ? h : layer.height,
        fitMode: props.fitMode as FitMode,
        background: props.background as unknown as readonly number[],
        step: props.step as readonly number[],
      });
    }
    accumulator.add(layer);
  }
  const result = accumulator?.result();
  if (result) await output(context, result);
}

// ---------------------------------------------------------------- Folder

export async function executeFolder(context: NodeExecutionContext<typeof folderDefinition>): Promise<void> {
  const assets = context.capabilities.assets;
  if (!assets.list) throw new Error("cascade.image.Folder: this host cannot list a folder (headless `cascade run` and the MCP can)");
  let files = await assets.list(context.props.pattern);
  const wanted = (context.props.extensions ?? "")
    .split(",")
    .map((extension) => extension.trim().replace(/^\./, "").toLowerCase())
    .filter(Boolean);
  if (wanted.length > 0) files = files.filter((file) => wanted.includes(file.slice(file.lastIndexOf(".") + 1).toLowerCase()));
  if (context.props.limit > 0) files = files.slice(0, context.props.limit);
  context.outputs.list.set(files);
  context.outputs.count.set(files.length);
}
