/**
 * What `cascade sweep` and `cascade look` share: find the image files a cook
 * made, put them on one labelled sheet through `cascade.image.ContactSheet`'s
 * own drawing code, and read the numbers off a file with `cascade.image.Measure`'s
 * maths, so an agent gets the answer from the JSON and never opens a PNG.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ProjectRoot } from '../../server/src/project.js';
import { composeContactSheet } from '../../packages/runtime/src/builtins/image/contactSheet.js';
import { measurePixels, type Measurement } from '../../packages/runtime/src/builtins/image/measure.js';
import { installHeadlessCanvas } from './headlessCanvas.js';

const SHEET_EXTENSIONS = /\.(png|jpe?g|webp)$/i;

export interface ImageFile {
  readonly port: string;
  /** Absolute. */
  readonly file: string;
}

/** The raster image files among one node's outputs (an image value is `{ path }`, project-relative). */
export function imageFiles(project: ProjectRoot, outputs: ReadonlyMap<string, unknown>): ImageFile[] {
  const found: ImageFile[] = [];
  for (const [port, value] of outputs) {
    const relative = typeof value === 'string' ? value : (value as { path?: unknown } | null | undefined)?.path;
    if (typeof relative !== 'string' || !SHEET_EXTENSIONS.test(relative)) continue;
    try {
      found.push({ port, file: path.isAbsolute(relative) ? relative : project.resolveMedia(relative) });
    } catch { /* outside the project: not ours to show */ }
  }
  return found;
}

export interface SheetTile {
  /** Absolute file, or null for a blank cell (a cook that failed). */
  readonly file: string | null;
  /** May hold several lines. */
  readonly label: string;
}

export interface SheetOptions {
  readonly out: string;
  readonly columns?: number;
  /** Cell width in pixels; 0 draws images at their own size. */
  readonly cellWidth?: number;
  readonly labelSize?: number;
}

export interface SheetResult {
  readonly file: string;
  readonly size: [number, number];
  readonly columns: number;
  readonly rows: number;
  readonly cell: [number, number];
}

export async function writeReviewSheet(tiles: readonly SheetTile[], options: SheetOptions): Promise<SheetResult> {
  const canvas = await installHeadlessCanvas();
  try {
    const images = await Promise.all(tiles.map(async (tile) => (tile.file ? new Uint8Array(await fs.readFile(tile.file)) : null)));
    const { bytes, layout } = await composeContactSheet(images, {
      columns: options.columns,
      cellWidth: options.cellWidth ?? 360,
      gap: 10,
      margin: 10,
      labels: tiles.map((tile) => tile.label),
      labelSize: options.labelSize ?? 14,
      background: [0.08, 0.08, 0.08, 1],
      labelColor: [0.92, 0.92, 0.92, 1],
    });
    await fs.mkdir(path.dirname(options.out), { recursive: true });
    await fs.writeFile(options.out, bytes);
    return { file: options.out, size: [layout.width, layout.height], columns: layout.columns, rows: layout.rows, cell: [layout.cell[0], layout.cell[1]] };
  } finally {
    canvas.dispose();
  }
}

/** Numbers about one image file: size, brightness, and the box of what is not background (Measure's defaults, `auto` foreground). */
export async function measureFile(file: string): Promise<{ pixels: string; size: [number, number]; mean: number; std: number; foreground: Measurement['foreground'] } | undefined> {
  try {
    const { default: sharp } = await import('sharp');
    const { data, info } = await sharp(file, { limitInputPixels: false }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const measured = measurePixels({ width: info.width, height: info.height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength) }, { bins: 0 });
    const pixels = createHash('sha1').update(`${info.width}x${info.height}`).update(data).digest('hex');
    return { pixels, size: measured.size, mean: measured.channels.luma.mean, std: measured.channels.luma.std, foreground: measured.foreground };
  } catch {
    return undefined;
  }
}
