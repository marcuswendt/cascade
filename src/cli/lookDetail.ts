/**
 * The one sheet `cascade piece` prints: every looked-at picture whole, a
 * 1:1 crop of the last one, and `ref.png` from the graph's folder when there is
 * one, so judging the composition, the marks and the match takes one image.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { writeReviewSheet, type SheetTile } from './sweepSheet.js';

/** A picture costs an agent by its pixels; the byte cap is the most a guarded reader will open. */
const MAX_PIXELS = 900_000;
const MAX_SIDE = 1500;
const MAX_CELL = 520;
const MAX_BYTES = 40_000;
const QUALITIES = [80, 68, 55, 45];

export interface CropBox { readonly left: number; readonly top: number; readonly width: number; readonly height: number }

/** The window of `size` with the most fine detail; the middle one when the picture is even. */
export async function detailBox(file: string, size: { width: number; height: number }): Promise<CropBox> {
  const { default: sharp } = await import('sharp');
  const { data, info } = await sharp(file, { limitInputPixels: false }).flatten().greyscale().raw().toBuffer({ resolveWithObject: true });
  const width = Math.min(size.width, info.width);
  const height = Math.min(size.height, info.height);
  const stride = info.channels;
  const energy = (left: number, top: number) => {
    let sum = 0;
    for (let y = top; y < top + height - 1; y += 3) {
      for (let x = left; x < left + width - 1; x += 3) {
        const at = (y * info.width + x) * stride;
        sum += Math.abs(data[at]! - data[at + stride]!) + Math.abs(data[at]! - data[at + info.width * stride]!);
      }
    }
    return sum;
  };
  const steps = [2, 1, 3, 0, 4];   // middle first, so a tie keeps the middle
  let best = { left: 0, top: 0, sum: -1 };
  for (const row of steps) {
    for (const column of steps) {
      const left = Math.round(((info.width - width) * column) / 4);
      const top = Math.round(((info.height - height) * row) / 4);
      const sum = energy(left, top);
      if (sum > best.sum) best = { left, top, sum };
    }
  }
  return { left: best.left, top: best.top, width, height };
}

/** `centre`: cut the crop around this pixel of the last picture instead of its busiest part. */
export async function writeDetailSheet(whole: readonly SheetTile[], reference: string, out: string, centre?: readonly [number, number]): Promise<{ file: string; size: [number, number]; bytes: number }> {
  const { default: sharp } = await import('sharp');
  const sizeOf = async (file: string) => {
    const { width = 1, height = 1 } = await sharp(file, { limitInputPixels: false }).metadata();
    return { width, height };
  };
  const main = whole[whole.length - 1]!.file!;
  const mainSize = await sizeOf(main);
  const ref = await fs.access(reference).then(() => true, () => false);
  const sizes = await Promise.all([...whole.map((tile) => sizeOf(tile.file!)), ...(ref ? [sizeOf(reference)] : [])]);
  const count = sizes.length + 1;
  const columns = count <= 3 ? count : Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / columns);
  const tallest = Math.max(...sizes.map(({ width, height }) => height / width));
  let cell = Math.max(48, Math.floor(Math.min(
    MAX_CELL,
    Math.max(160, ...sizes.map(({ width }) => width)),
    MAX_SIDE / columns,
    MAX_SIDE / (rows * tallest),
    Math.sqrt(MAX_PIXELS / (columns * rows * tallest)),
  )));
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-look-'));
  try {
    for (;;) {
      const tiles = [...whole];
      // Cut at the cell's own size, so the sheet draws it pixel for pixel. A picture already shown at full size needs no crop.
      if (mainSize.width > cell) {
        const size = { width: cell, height: Math.max(1, Math.round(cell * Math.min(tallest, 1.25))) };
        const within = (at: number, length: number, full: number) => Math.max(0, Math.min(full - length, Math.round(at - length / 2)));
        const height = Math.min(size.height, mainSize.height);
        const box = centre
          ? { left: within(centre[0], cell, mainSize.width), top: within(centre[1], height, mainSize.height), width: cell, height }
          : await detailBox(main, size);
        const crop = path.join(scratch, 'detail.png');
        await sharp(main, { limitInputPixels: false }).extract(box).png().toFile(crop);
        tiles.push({ file: crop, label: `detail 1:1 at ${box.left},${box.top}` });
      }
      if (ref) tiles.push({ file: reference, label: 'ref.png' });
      const sheet = await writeReviewSheet(tiles, { out: path.join(scratch, 'sheet.png'), cellWidth: cell, columns: Math.min(columns, tiles.length) });
      for (const quality of QUALITIES) {
        const bytes = await sharp(sheet.file).flatten().jpeg({ quality, mozjpeg: true }).toBuffer();
        if (bytes.length > MAX_BYTES && !(cell <= 48 && quality === QUALITIES[QUALITIES.length - 1])) continue;
        await fs.mkdir(path.dirname(out), { recursive: true });
        await fs.writeFile(out, bytes);
        return { file: out, size: sheet.size, bytes: bytes.length };
      }
      cell = Math.max(48, Math.round(cell * 0.85));
    }
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
