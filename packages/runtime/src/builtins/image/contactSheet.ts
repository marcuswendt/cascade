import type { ImagePixels, NodeExecutionContext } from "@cascade/contracts";

import type { contactSheetDefinition } from "./definitions.js";
import { readPixels } from "./io.js";
import { kernelsOf } from "./kernels.js";

/**
 * `cascade.image.ContactSheet` — several images as one labelled grid.
 *
 * The selection loop is a ladder of three to five options and a pick, and the
 * pick is made by looking at them side by side. So the sheet is a node rather
 * than a script beside the graph: a graph can end in one, and `cascade ladder`
 * lays out its variants with the same layout and drawing code below.
 *
 * `portable` with `assets`, like `cascade.geo.Render`: it reads each image
 * through the asset capability, decodes it with `createImageBitmap` and draws
 * on an `OffscreenCanvas`, which both hosts supply (the headless one through
 * @napi-rs/canvas). Its declaration is in `definitions.ts` with the rest of
 * the library, so Studio's first paint carries the literal and not this body.
 */

export interface ContactSheetOptions {
  readonly columns?: number;
  readonly gap?: number;
  readonly cellWidth?: number;
  readonly labels?: readonly string[];
  readonly labelSize?: number;
  /** RGBA, 0 to 1. */
  readonly background?: readonly number[];
  readonly labelColor?: readonly number[];
  /** `cover` fills each cell and crops the overflow; `contain` (default) letterboxes. */
  readonly fit?: "contain" | "cover";
  /** Cell width / height; needs `cellWidth`. */
  readonly aspect?: number;
  /** Pixels around the sheet; default is `gap`. */
  readonly margin?: number;
  /** `jpeg` writes a JPEG at `quality` (1 to 100); default PNG. */
  readonly format?: "png" | "jpeg";
  readonly quality?: number;
  /** Shrinks held pixels to a cell's size before they are drawn (the host's resample kernel). */
  /** Encodes the finished sheet's pixels as a PNG on the host's fast encoder; the canvas encoder answers when absent or when it throws. */
  readonly encodePng?: (pixels: ImagePixels) => Promise<Uint8Array>;
  readonly shrink?: (source: ImagePixels, width: number, height: number) => Promise<ImagePixels>;
}

export interface SheetCell {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** Top-left of the label line. */
  readonly labelX: number;
  readonly labelY: number;
  /** The part of the source drawn, in source pixels: the whole image unless `cover` crops it. */
  readonly source: readonly [number, number, number, number];
}

export interface SheetLayout {
  readonly width: number;
  readonly height: number;
  readonly columns: number;
  readonly rows: number;
  readonly cell: readonly [number, number];
  readonly labelHeight: number;
  readonly cells: readonly SheetCell[];
}

/**
 * Where each image goes. By default every cell is as wide as the widest image
 * and as tall as the tallest, and images keep their size. With `cellWidth`,
 * cells are that wide and as tall as the tallest image needs at that width,
 * and each image is scaled to fit. Either way an image is centred in its cell
 * and never cropped, in whole pixels, so a sheet is the same bytes every run.
 */
export function contactSheetLayout(
  sizes: readonly (readonly [number, number])[],
  options: { columns?: number; gap?: number; cellWidth?: number; labelHeight?: number; fit?: "contain" | "cover"; aspect?: number; margin?: number } = {},
): SheetLayout {
  const count = sizes.length;
  if (!count) throw new Error("cascade.image.ContactSheet needs at least one image: wire images, a Folder list or `items`");
  for (const [width, height] of sizes) {
    if (!(width > 0 && height > 0)) throw new Error(`cascade.image.ContactSheet: an image is ${width}x${height}`);
  }
  const gap = Math.max(0, Math.round(options.gap ?? 16));
  const margin = options.margin !== undefined && options.margin >= 0 ? Math.round(options.margin) : gap;
  const columns = Math.min(count, options.columns && options.columns > 0 ? Math.round(options.columns) : Math.ceil(Math.sqrt(count)));
  const rows = Math.ceil(count / columns);
  const scaled = Boolean(options.cellWidth && options.cellWidth > 0);
  const cover = options.fit === "cover";
  const cellWidth = scaled ? Math.round(options.cellWidth!) : Math.max(...sizes.map(([width]) => width));
  const aspect = scaled && options.aspect && options.aspect > 0 ? options.aspect : 0;
  const cellHeight = aspect
    ? Math.max(1, Math.round(cellWidth / aspect))
    : scaled
      ? Math.max(...sizes.map(([width, height]) => Math.round((height * cellWidth) / width)))
      : Math.max(...sizes.map(([, height]) => height));
  const labelHeight = Math.max(0, Math.round(options.labelHeight ?? 0));
  const cells = sizes.map(([width, height], index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    const left = margin + column * (cellWidth + gap);
    const top = margin + row * (cellHeight + labelHeight + gap);
    if (cover) {
      // Scale to fill the cell, then crop the overflow evenly from both sides.
      const fill = Math.max(cellWidth / width, cellHeight / height);
      const visibleWidth = Math.min(width, cellWidth / fill);
      const visibleHeight = Math.min(height, cellHeight / fill);
      return {
        x: left, y: top, width: cellWidth, height: cellHeight, labelX: left, labelY: top + cellHeight,
        source: [(width - visibleWidth) / 2, (height - visibleHeight) / 2, visibleWidth, visibleHeight] as const,
      };
    }
    // Native size unless a cell width was asked for; never cropped.
    const fit = Math.min(cellWidth / width, cellHeight / height);
    const scale = scaled ? fit : Math.min(1, fit);
    const drawnWidth = Math.max(1, Math.round(width * scale));
    const drawnHeight = Math.max(1, Math.round(height * scale));
    return {
      x: left + Math.floor((cellWidth - drawnWidth) / 2),
      y: top + Math.floor((cellHeight - drawnHeight) / 2),
      width: drawnWidth,
      height: drawnHeight,
      labelX: left,
      labelY: top + cellHeight,
      source: [0, 0, width, height] as const,
    };
  });
  return {
    width: 2 * margin + columns * cellWidth + (columns - 1) * gap,
    height: 2 * margin + rows * (cellHeight + labelHeight) + (rows - 1) * gap,
    columns,
    rows,
    cell: [cellWidth, cellHeight],
    labelHeight,
    cells,
  };
}

interface Bitmap {
  readonly width: number;
  readonly height: number;
  close?(): void;
}

interface SheetContext {
  fillStyle: string;
  font: string;
  textBaseline: string;
  imageSmoothingEnabled: boolean;
  imageSmoothingQuality: string;
  fillRect(x: number, y: number, width: number, height: number): void;
  drawImage(image: Bitmap, sx: number, sy: number, sw: number, sh: number, x: number, y: number, width: number, height: number): void;
  fillText(text: string, x: number, y: number, maxWidth?: number): void;
  getImageData(x: number, y: number, width: number, height: number): { data: Uint8ClampedArray };
}

interface SheetSurface {
  readonly width: number;
  readonly height: number;
  getContext(kind: "2d"): SheetContext | null;
  convertToBlob(options?: { type?: string; quality?: number }): Promise<{ arrayBuffer(): Promise<ArrayBuffer> }>;
}

/** The host's canvas, read here and nowhere else (see `cascade.geo.Render`). */
function host(): {
  surface: (width: number, height: number) => SheetSurface;
  decode: (source: SheetImage) => Promise<Bitmap>;
} {
  const globals = globalThis as {
    OffscreenCanvas?: new (width: number, height: number) => SheetSurface;
    createImageBitmap?: (source: unknown) => Promise<Bitmap>;
    ImageData?: new (data: Uint8ClampedArray, width: number, height: number) => unknown;
    Blob?: new (parts: unknown[]) => unknown;
  };
  const Canvas = globals.OffscreenCanvas;
  const createBitmap = globals.createImageBitmap;
  if (!Canvas || !createBitmap || !globals.Blob) {
    throw new Error("cascade.image.ContactSheet needs OffscreenCanvas and createImageBitmap, which this host does not provide");
  }
  const BlobType = globals.Blob;
  return {
    surface: (width, height) => new Canvas(width, height),
    decode: async (source) => {
      if (source instanceof Uint8Array) return createBitmap(new BlobType([source]));
      // Pixels the run already holds: drawn from a canvas, with no decode.
      if (!globals.ImageData) throw new Error("cascade.image.ContactSheet needs ImageData, which this host does not provide");
      const held = new Canvas(source.width, source.height);
      const context = held.getContext("2d") as unknown as { putImageData(data: unknown, x: number, y: number): void } | null;
      if (!context) throw new Error("cascade.image.ContactSheet: no 2D context");
      context.putImageData(new globals.ImageData(source.data, source.width, source.height), 0, 0);
      return held as unknown as Bitmap;
    },
  };
}

/** One sheet image: encoded bytes, or pixels a run already holds. */
type SheetImage = Uint8Array | ImagePixels;

function css(colour: readonly number[] | undefined, fallback: readonly number[]): string {
  const [r = 0, g = 0, b = 0, a = 1] = colour ?? fallback;
  return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a})`;
}

/**
 * Encoded images (PNG, JPEG, WebP) or held pixels in, one sheet out (PNG, or
 * JPEG with `format`). A `null` image is a blank cell, the size of the first
 * real image's cell. A label may hold several lines (`\n`).
 */
export async function composeContactSheet(
  images: readonly (SheetImage | null)[],
  options: ContactSheetOptions = {},
): Promise<{ bytes: Uint8Array; layout: SheetLayout }> {
  const canvas = host();
  const bitmaps: (Bitmap | null)[] = [];
  /** Held pixels wait undecoded: their size is known, and a big one is shrunk to its cell before it costs a canvas. */
  const waiting = new Map<number, ImagePixels>();
  try {
    for (const [index, image] of images.entries()) {
      if (image && !(image instanceof Uint8Array) && options.shrink) {
        waiting.set(index, image);
        bitmaps.push({ width: image.width, height: image.height });
      } else bitmaps.push(image ? await canvas.decode(image) : null);
    }
    const first = bitmaps.find((bitmap): bitmap is Bitmap => bitmap !== null);
    if (!first) throw new Error("cascade.image.ContactSheet needs at least one image that exists: wire images, a Folder list or `items`");
    const labels = options.labels ?? [];
    const labelSize = Math.round(options.labelSize ?? 14);
    const labelled = labels.some((label) => label.trim().length > 0);
    const lines = Math.max(1, ...labels.map((label) => label.split("\n").length));
    const layout = contactSheetLayout(bitmaps.map((bitmap) => [(bitmap ?? first).width, (bitmap ?? first).height] as const), {
      columns: options.columns,
      gap: options.gap,
      cellWidth: options.cellWidth,
      fit: options.fit,
      aspect: options.aspect,
      margin: options.margin,
      labelHeight: labelled ? Math.round(labelSize * (0.8 + lines)) + Math.round(labelSize * 0.2) * (lines - 1) : 0,
    });
    const surface = canvas.surface(layout.width, layout.height);
    const context = surface.getContext("2d");
    if (!context) throw new Error("cascade.image.ContactSheet: no 2D context");
    context.fillStyle = css(options.background, [1, 1, 1, 1]);
    context.fillRect(0, 0, layout.width, layout.height);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    for (const [index, cell] of layout.cells.entries()) {
      let bitmap = bitmaps[index];
      if (!bitmap) continue;
      let [sx, sy, sw, sh] = cell.source;
      const held = waiting.get(index);
      if (held) {
        // Shrink to about the cell's own pixels when the source is more than twice as big, so a 50 MP photo
        // in a 400 px cell costs a 400 px canvas and not a 200 MB one; the canvas then draws it near 1:1.
        const scale = cell.width / sw;
        if (scale < 0.5) {
          const shrunk = await options.shrink!(held, Math.max(1, Math.round(held.width * scale)), Math.max(1, Math.round(held.height * scale)));
          [sx, sy, sw, sh] = [sx * scale, sy * scale, sw * scale, sh * scale];
          bitmap = await canvas.decode(shrunk);
        } else bitmap = await canvas.decode(held);
        bitmaps[index] = bitmap;
        waiting.delete(index);
      }
      context.drawImage(bitmap, sx, sy, sw, sh, cell.x, cell.y, cell.width, cell.height);
      // Each decoded bitmap goes as soon as it is drawn; the `finally` below closes the rest.
      if (held) { bitmap.close?.(); bitmaps[index] = null; }
    }
    if (labelled) {
      context.fillStyle = css(options.labelColor, [0.1, 0.1, 0.1, 1]);
      context.font = `${labelSize}px sans-serif`;
      context.textBaseline = "top";
      const pitch = Math.round(labelSize * 1.2);
      layout.cells.forEach((cell, index) => {
        const label = labels[index];
        if (!label) return;
        label.split("\n").forEach((line, row) => {
          if (line) context.fillText(line, cell.labelX, cell.labelY + Math.round(labelSize * 0.4) + row * pitch, layout.cell[0]);
        });
      });
    }
    const jpeg = options.format === "jpeg";
    if (!jpeg && options.encodePng) {
      try {
        const sheet = context.getImageData(0, 0, layout.width, layout.height);
        return { bytes: await options.encodePng({ width: layout.width, height: layout.height, data: sheet.data }), layout };
      } catch { /* the canvas encoder below */ }
    }
    const type = jpeg ? "image/jpeg" : "image/png";
    // `type` is the browser's name; the headless canvas (napi-rs) names it `mime`, so both are given.
    const blob = await surface.convertToBlob({ type, mime: type, ...(jpeg ? { quality: Math.min(1, Math.max(0.01, (options.quality ?? 85) / 100)) } : {}) } as { type?: string; quality?: number });
    return { bytes: new Uint8Array(await blob.arrayBuffer()), layout };
  } finally {
    for (const bitmap of bitmaps) bitmap?.close?.();
  }
}

/** An image value or a path, as the asset reference to read it by. */
function imageReference(value: unknown): { path: string } | undefined {
  if (typeof value === "string" && value) return { path: value };
  const candidate = (value as { path?: unknown } | null | undefined)?.path;
  return typeof candidate === "string" && candidate ? { path: candidate } : undefined;
}

/** `items`: one `label|path` (or `label=path`) per line; a relative path goes under `base`. */
export function parseItems(text: string, base: string): { label: string; path: string }[] {
  const root = base.replace(/\/+$/, "");
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const at = line.search(/[|=]/);
      const label = at < 0 ? "" : line.slice(0, at).trim();
      const path = (at < 0 ? line : line.slice(at + 1)).trim();
      return { label, path: path && root && !path.startsWith("/") ? `${root}/${path}` : path };
    });
}

export async function executeContactSheet(
  context: NodeExecutionContext<typeof contactSheetDefinition>,
): Promise<void> {
  const { props } = context;
  const items = parseItems(props.items, props.base);
  const references = [...context.inputs.images, ...(context.inputs.list ?? [])]
    .map((value) => {
      const reference = imageReference(value);
      // A list entry may carry its own `label` (cascade.video.Frames does); the `labels` prop wins.
      const label = (value as { label?: unknown } | null | undefined)?.label;
      return reference && typeof label === "string" ? { ...reference, label } : reference;
    })
    .filter((reference): reference is { path: string; label?: string } => reference !== undefined);
  const pixels: (ImagePixels | null)[] = [];
  for (const item of items) {
    // A missing file leaves its cell blank, as the project's views sheet did.
    pixels.push(item.path ? await readPixels(context, { path: item.path }).catch(() => null) : null);
  }
  for (const reference of references) pixels.push(await readPixels(context, reference));
  const jpeg = /\.jpe?g$/i.test(props.filename);
  const { bytes: sheet, layout } = await composeContactSheet(pixels, {
    columns: props.columns,
    gap: props.gap,
    margin: props.margin,
    cellWidth: props.cellWidth,
    fit: props.fit as "contain" | "cover",
    aspect: props.aspect,
    format: jpeg ? "jpeg" : "png",
    quality: props.quality,
    shrink: kernelsOf(context.capabilities.assets).resample,
    encodePng: kernelsOf(context.capabilities.assets).encodePng,
    labels: [...items.map((item) => item.label), ...references.map((reference, index) => (props.labels ? props.labels.split("\n")[index] : undefined) || reference.label || "")],
    labelSize: props.labelSize,
    background: props.background as unknown as readonly number[],
    labelColor: props.labelColor as unknown as readonly number[],
  });
  const asset = await context.capabilities.assets.write(
    sheet,
    { mediaType: jpeg ? "image/jpeg" : "image/png", suggestedName: props.filename },
    { signal: context.signal },
  );
  context.outputs.asset.set(asset);
  context.outputs.info.set({
    size: [layout.width, layout.height],
    columns: layout.columns,
    rows: layout.rows,
    cell: [...layout.cell],
    count: layout.cells.length,
    cells: layout.cells.map((cell) => ({ x: cell.x, y: cell.y, width: cell.width, height: cell.height })),
  });
  context.outputs.image.set({
    path: asset.path ?? props.filename,
    size: [layout.width, layout.height],
    channels: "rgba",
    depth: "u8",
    space: "srgb",
  });
}
