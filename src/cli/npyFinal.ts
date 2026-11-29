/**
 * The full-resolution file for an image whose pixels live in a float `.npy`.
 *
 * Still nodes (upres, the print stages) return a handle `{ npy, size, preview }`
 * where `npy` is the real result and `preview` a PNG of at most 1600 px. The
 * image port a run saves carries the preview, so `--out` and `sweep` used to
 * write the 1600 px preview for a 4096 px result. This finds the `.npy` that
 * stands behind a saved preview and writes it as an 8-bit sRGB PNG, rounded the
 * way the stages round their previews (`x * 255 + 0.5`, clipped).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { readNpy } from '../utils/npy.js';
import { writeFileAtomic } from '../../server/src/atomicWrite.js';

const pathOf = (value: unknown): string | undefined => {
  const found = typeof value === 'string' ? value : (value as { path?: unknown } | null | undefined)?.path;
  return typeof found === 'string' && found ? found : undefined;
};

/** The `.npy` behind an image port's value: its own `npy`, or a sibling handle whose `preview` is this image. Undefined when there is none. */
export function npyBehind(values: ReadonlyMap<string, unknown> | undefined, port: string): string | undefined {
  const own = (values?.get(port) as { npy?: unknown } | null | undefined)?.npy;
  if (typeof own === 'string' && own.endsWith('.npy')) return own;
  const preview = pathOf(values?.get(port));
  if (!preview || !values) return undefined;
  for (const value of values.values()) {
    const handle = value as { npy?: unknown; preview?: unknown } | null | undefined;
    if (typeof handle?.npy === 'string' && handle.npy.endsWith('.npy') && pathOf(handle.preview) === preview) return handle.npy;
  }
  return undefined;
}

/**
 * Writes `file` (a `.npy` of shape H x W x 1, 3 or 4) to `destination` as a PNG.
 * Returns the size written, or null when the array is not an image or is no
 * bigger than `previewWidth` (the preview already is the full image then).
 */
export async function writeNpyPng(file: string, destination: string, previewWidth = 0): Promise<[number, number] | null> {
  const raw = await fs.readFile(file);
  const buffer = raw.byteOffset === 0 && raw.byteLength === raw.buffer.byteLength ? raw.buffer : raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
  const { data, shape } = readNpy(buffer as ArrayBuffer);
  const [height = 0, width = 0, channels = 1] = shape.length === 2 ? [shape[0], shape[1], 1] : shape;
  if (shape.length < 2 || shape.length > 3 || ![1, 3, 4].includes(channels) || width <= previewWidth) return null;
  const bytes = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i += 1) {
    const x = data[i]!;
    bytes[i] = x <= 0 ? 0 : x >= 1 ? 255 : Math.floor(x * 255 + 0.5);
  }
  const { default: sharp } = await import('sharp');
  const png = await sharp(bytes, { raw: { width, height, channels: channels as 1 | 3 | 4 }, limitInputPixels: false })
    .png({ compressionLevel: 6, adaptiveFiltering: true }).toBuffer();
  await writeFileAtomic(destination, png, { makeDirectory: true });
  return [width, height];
}

/** A project-relative or absolute `.npy` path, absolute. */
export const npyFile = (root: string, file: string): string => (path.isAbsolute(file) ? file : path.resolve(root, file));
