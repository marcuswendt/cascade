import type { NodeExecutionContext } from "@cascade/contracts";

import type { curvesDefinition, frameDefinition, levelsDefinition, maskDefinition, vignetteDefinition } from "./definitionsLibrary.js";
import { gaussianBlur } from "./filters.js";
import { normalizeColor, output, readPlanar } from "./io.js";
import { Planar, type RGBA } from "./planar.js";

/**
 * Round 3's pixel nodes (Wave 3): `Levels`, `Curves`, `Mask`, `Vignette` and
 * `Frame`. Each reads one image as a `Planar` (grey or colour, any alpha),
 * works in 0..1 floats, and writes 8-bit RGBA like every `cascade.image.*`
 * node. `Export Batch` and `ICC Soft Proof` are in `libraryOut.ts`.
 */

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

// ---------------------------------------------------------------- Levels

/** One channel's levels as a function: input window, gamma, then the output range. */
export function levelsFunction(inBlack: number, inWhite: number, gamma: number, outBlack: number, outWhite: number): (value: number) => number {
  const span = Math.max(1e-6, inWhite - inBlack);
  const inverse = 1 / Math.max(0.01, gamma);
  return (value) => outBlack + Math.pow(clamp01((value - inBlack) / span), inverse) * (outWhite - outBlack);
}

export function levelsPlanar(
  source: Planar,
  props: { readonly channel: string; readonly inBlack: number; readonly inWhite: number; readonly gamma: number; readonly outBlack: number; readonly outWhite: number },
): Planar {
  const result = source.toRGBA();
  const apply = levelsFunction(props.inBlack, props.inWhite, props.gamma, props.outBlack, props.outWhite);
  const wanted = props.channel === "r" ? [0] : props.channel === "g" ? [1] : props.channel === "b" ? [2] : [0, 1, 2];
  for (const c of wanted) {
    const channel = result.channels[c]!;
    for (let i = 0; i < channel.length; i++) channel[i] = apply(channel[i]!);
  }
  return result;
}

export async function executeLevels(context: NodeExecutionContext<typeof levelsDefinition>): Promise<void> {
  const source = await readPlanar(context, context.inputs.image);
  if (!source) return;
  await output(context, levelsPlanar(source, context.props));
}

// ---------------------------------------------------------------- Curves

type Point = readonly [number, number];

function cleanPoints(value: unknown): Point[] {
  const list = Array.isArray(value) ? value : [];
  const points: Point[] = [];
  for (const item of list) {
    if (Array.isArray(item) && Number.isFinite(item[0]) && Number.isFinite(item[1])) points.push([clamp01(item[0]), clamp01(item[1])]);
  }
  points.sort((a, b) => a[0] - b[0]);
  // One y per x: a later point at the same x wins.
  return points.filter((point, i) => i === points.length - 1 || points[i + 1]![0] !== point[0]);
}

/**
 * A monotone cubic (Fritsch–Carlson) through the points, sampled to a table of
 * `size` entries over 0..1. Monotone means the curve never overshoots between
 * points, so it cannot invert tones the points did not.
 */
export function curveTable(value: unknown, size = 1024): Float32Array {
  const points = cleanPoints(value);
  const table = new Float32Array(size);
  if (points.length === 0) {
    for (let i = 0; i < size; i++) table[i] = i / (size - 1);
    return table;
  }
  if (points.length === 1) return table.fill(points[0]![1]);
  const n = points.length;
  const h: number[] = [];
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    h.push(points[i + 1]![0] - points[i]![0]);
    d.push((points[i + 1]![1] - points[i]![1]) / h[i]!);
  }
  const m: number[] = new Array(n);
  m[0] = d[0]!;
  m[n - 1] = d[n - 2]!;
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1]! * d[i]! <= 0 ? 0 : (d[i - 1]! + d[i]!) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i]! / d[i]!;
    const b = m[i + 1]! / d[i]!;
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * d[i]!;
      m[i + 1] = t * b * d[i]!;
    }
  }
  let segment = 0;
  for (let i = 0; i < size; i++) {
    const x = i / (size - 1);
    if (x <= points[0]![0]) { table[i] = points[0]![1]; continue; }
    if (x >= points[n - 1]![0]) { table[i] = points[n - 1]![1]; continue; }
    while (segment < n - 2 && x > points[segment + 1]![0]) segment++;
    const t = (x - points[segment]![0]) / h[segment]!;
    const t2 = t * t;
    const t3 = t2 * t;
    table[i] =
      clamp01(
        (2 * t3 - 3 * t2 + 1) * points[segment]![1] +
        (t3 - 2 * t2 + t) * h[segment]! * m[segment]! +
        (-2 * t3 + 3 * t2) * points[segment + 1]![1] +
        (t3 - t2) * h[segment]! * m[segment + 1]!,
      );
  }
  return table;
}

function lookup(table: Float32Array, value: number): number {
  const position = clamp01(value) * (table.length - 1);
  const low = Math.floor(position);
  const high = Math.min(table.length - 1, low + 1);
  return table[low]! + (table[high]! - table[low]!) * (position - low);
}

export function curvesPlanar(
  source: Planar,
  props: { readonly master: unknown; readonly red: unknown; readonly green: unknown; readonly blue: unknown },
): Planar {
  const result = source.toRGBA();
  const master = curveTable(props.master);
  const tables = [curveTable(props.red), curveTable(props.green), curveTable(props.blue)];
  for (let c = 0; c < 3; c++) {
    const channel = result.channels[c]!;
    const own = tables[c]!;
    for (let i = 0; i < channel.length; i++) channel[i] = lookup(master, lookup(own, channel[i]!));
  }
  return result;
}

export async function executeCurves(context: NodeExecutionContext<typeof curvesDefinition>): Promise<void> {
  const source = await readPlanar(context, context.inputs.image);
  if (!source) return;
  await output(context, curvesPlanar(source, context.props));
}

// ---------------------------------------------------------------- Mask

/** Exact coverage of the pixel [p, p+1] by the span [a, b]. */
function spanCoverage(p: number, a: number, b: number): number {
  return Math.max(0, Math.min(p + 1, b) - Math.max(p, a));
}

export function maskPlanar(
  source: Planar | null,
  props: {
    readonly mode: string; readonly low: number; readonly high: number; readonly keyColor: unknown; readonly tolerance: number;
    readonly softness: number; readonly shape: readonly number[]; readonly size: readonly number[]; readonly feather: number;
    readonly invert: boolean; readonly cutout: boolean;
  },
): Planar {
  const width = source ? source.width : props.size[0]!;
  const height = source ? source.height : props.size[1]!;
  const rgba = source?.toRGBA() ?? null;
  const mask = Planar.grayscale(width, height);
  const data = mask.channels[0]!;
  if (props.mode === "luminance" || props.mode === "color-key") {
    if (!rgba) throw new Error(`cascade.image.Mask: ${props.mode} needs an image wired in`);
    const [r, g, b] = rgba.channels as [Float32Array, Float32Array, Float32Array];
    if (props.mode === "luminance") {
      const span = Math.max(1e-6, props.high - props.low);
      for (let i = 0; i < data.length; i++) data[i] = clamp01((0.2126 * r[i]! + 0.7152 * g[i]! + 0.0722 * b[i]! - props.low) / span);
    } else {
      const key = normalizeColor(props.keyColor);
      const soft = Math.max(1e-6, props.softness);
      for (let i = 0; i < data.length; i++) {
        const distance = Math.hypot(r[i]! - key.r, g[i]! - key.g, b[i]! - key.b);
        data[i] = clamp01((distance - props.tolerance) / soft);
      }
    }
  } else {
    const [sx, sy, sw, sh] = props.shape as [number, number, number, number];
    const x0 = sx * width, y0 = sy * height, x1 = (sx + sw) * width, y1 = (sy + sh) * height;
    if (props.mode === "rect") {
      for (let y = 0; y < height; y++) {
        const cy = spanCoverage(y, y0, y1);
        for (let x = 0; x < width; x++) data[y * width + x] = cy * spanCoverage(x, x0, x1);
      }
    } else {
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      const rx = Math.max(1e-6, (x1 - x0) / 2), ry = Math.max(1e-6, (y1 - y0) / 2);
      const scale = (rx + ry) / 2;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const n = Math.hypot((x + 0.5 - cx) / rx, (y + 0.5 - cy) / ry);
          // Signed distance in pixels is about (1 - n) * radius: one pixel of antialiasing.
          data[y * width + x] = clamp01(0.5 + (1 - n) * scale);
        }
      }
    }
  }
  const softened = props.feather > 0 ? gaussianBlur(mask, props.feather, false) : mask;
  const values = softened.channels[0]!;
  if (props.invert) for (let i = 0; i < values.length; i++) values[i] = 1 - values[i]!;
  if (props.cutout && rgba) {
    const alpha = rgba.channels[3]!;
    for (let i = 0; i < alpha.length; i++) alpha[i] = alpha[i]! * values[i]!;
    return rgba;
  }
  const result = Planar.rgba(width, height);
  for (let c = 0; c < 3; c++) result.channels[c]!.set(values);
  result.fill(3, 1);
  return result;
}

export async function executeMask(context: NodeExecutionContext<typeof maskDefinition>): Promise<void> {
  const source = await readPlanar(context, context.inputs.image);
  await output(context, maskPlanar(source, context.props));
}

// ---------------------------------------------------------------- Vignette

const smooth = (edge0: number, edge1: number, x: number): number => {
  const t = clamp01((x - edge0) / Math.max(1e-6, edge1 - edge0));
  return t * t * (3 - 2 * t);
};

export function vignettePlanar(
  source: Planar,
  props: { readonly strength: number; readonly radius: number; readonly softness: number; readonly roundness: number; readonly center: readonly number[]; readonly color: unknown },
): Planar {
  const result = source.toRGBA();
  const { width, height } = result;
  const [cx, cy] = props.center as [number, number];
  const tint = normalizeColor(props.color);
  const longest = Math.max(width, height);
  // Distance from the centre in the unit where the image is a square (roundness 0) or a circle (1).
  const kx = 1 + (width / longest - 1) * props.roundness;
  const ky = 1 + (height / longest - 1) * props.roundness;
  const dist = (nx: number, ny: number): number => Math.hypot((nx - cx) * kx, (ny - cy) * ky);
  const farthest = Math.max(dist(0, 0), dist(1, 0), dist(0, 1), dist(1, 1), 1e-6);
  const [r, g, b] = result.channels as [Float32Array, Float32Array, Float32Array];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const d = dist((x + 0.5) / width, (y + 0.5) / height) / farthest;
      const k = smooth(props.radius, props.radius + props.softness, d) * props.strength;
      if (k <= 0) continue;
      const i = y * width + x;
      r[i] = r[i]! + (tint.r - r[i]!) * k;
      g[i] = g[i]! + (tint.g - g[i]!) * k;
      b[i] = b[i]! + (tint.b - b[i]!) * k;
    }
  }
  return result;
}

export async function executeVignette(context: NodeExecutionContext<typeof vignetteDefinition>): Promise<void> {
  const source = await readPlanar(context, context.inputs.image);
  if (!source) return;
  await output(context, vignettePlanar(source, context.props));
}

// ---------------------------------------------------------------- Frame

function fillRect(target: Planar, x: number, y: number, w: number, h: number, color: Required<RGBA>): void {
  const left = Math.max(0, x), top = Math.max(0, y);
  const right = Math.min(target.width, x + w), bottom = Math.min(target.height, y + h);
  const values = [color.r, color.g, color.b, color.a];
  for (let row = top; row < bottom; row++) {
    for (let c = 0; c < 4; c++) target.channels[c]!.fill(values[c]!, row * target.width + left, row * target.width + right);
  }
}

export interface FrameProps {
  readonly mat: number; readonly matColor: unknown; readonly bleed: number; readonly cropMarks: boolean;
  readonly markLength: number; readonly markOffset: number; readonly markWeight: number; readonly markColor: unknown; readonly slugColor: unknown;
}

/**
 * Canvas, outside in: slug (paper, with the marks), bleed, trim (image on its
 * mat). The trim edge is where the marks point, so a printer cuts there.
 */
export function framePlanar(source: Planar, props: FrameProps): Planar {
  const image = source.toRGBA();
  const gap = Math.max(props.markOffset, props.bleed);
  const slug = props.cropMarks ? gap + props.markLength : 0;
  const trimW = image.width + 2 * props.mat;
  const trimH = image.height + 2 * props.mat;
  const width = trimW + 2 * (props.bleed + slug);
  const height = trimH + 2 * (props.bleed + slug);
  const matColor = normalizeColor(props.matColor);
  const canvas = Planar.solid(width, height, normalizeColor(props.slugColor));
  fillRect(canvas, slug, slug, trimW + 2 * props.bleed, trimH + 2 * props.bleed, matColor);
  const ox = slug + props.bleed + props.mat;
  const oy = slug + props.bleed + props.mat;
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const from = y * image.width + x;
      const to = (oy + y) * width + ox + x;
      const alpha = image.channels[3]![from]!;
      for (let c = 0; c < 3; c++) canvas.channels[c]![to] = image.channels[c]![from]! * alpha + canvas.channels[c]![to]! * (1 - alpha);
      canvas.channels[3]![to] = alpha + canvas.channels[3]![to]! * (1 - alpha);
    }
  }
  if (props.cropMarks) {
    const mark = normalizeColor(props.markColor);
    const weight = props.markWeight;
    const half = Math.floor(weight / 2);
    const left = slug + props.bleed, top = left;
    const right = left + trimW, bottom = top + trimH;
    for (const [px, dx] of [[left, -1], [right, 1]] as const) {
      for (const [py, dy] of [[top, -1], [bottom, 1]] as const) {
        const hx = dx < 0 ? px - gap - props.markLength : px + gap;
        fillRect(canvas, hx, py - half, props.markLength, weight, mark);
        const vy = dy < 0 ? py - gap - props.markLength : py + gap;
        fillRect(canvas, px - half, vy, weight, props.markLength, mark);
      }
    }
  }
  return canvas;
}

export async function executeFrame(context: NodeExecutionContext<typeof frameDefinition>): Promise<void> {
  const source = await readPlanar(context, context.inputs.image);
  if (!source) return;
  await output(context, framePlanar(source, context.props));
}
