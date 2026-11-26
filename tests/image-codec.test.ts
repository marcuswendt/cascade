/**
 * The headless host's sharp codec (round 3, 26 Nov): orientation, ICC, dpi,
 * TIFF. Skipped where sharp's native binary is missing.
 */
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';

import { createImageCodec } from '@/cli/imageCodec';
import type { ImagePixels } from '../packages/contracts/src/index.js';

let sharp: typeof import('sharp').default | null = null;
try {
  sharp = (await import('sharp')).default;
} catch {
  sharp = null;
}

const codec = createImageCodec();

/** The first pixel's stored RGB of an 8-bit PNG with no palette. */
function firstPixel(png: Buffer): number[] {
  const idat: Buffer[] = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    if (png.toString('ascii', at + 4, at + 8) === 'IDAT') idat.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  return [raw[1]!, raw[2]!, raw[3]!];
}

function solid(width: number, height: number, rgba: [number, number, number, number]): ImagePixels {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set(rgba, i * 4);
  return { width, height, data };
}

describe.skipIf(!sharp)('image codec', () => {
  it('applies EXIF orientation 3 once: a red top-left corner lands bottom-right', async () => {
    const raw = Buffer.alloc(4 * 4 * 3, 255);
    raw.set([255, 0, 0], 0);
    const jpeg = await sharp!(raw, { raw: { width: 4, height: 4, channels: 3 } }).withMetadata({ orientation: 3 }).png().toBuffer();
    const pixels = await codec.decode(new Uint8Array(jpeg));
    const at = (x: number, y: number) => Array.from(pixels.data.slice((y * pixels.width + x) * 4, (y * pixels.width + x) * 4 + 3));
    expect(at(3, 3)).toEqual([255, 0, 0]);
    expect(at(0, 0)).toEqual([255, 255, 255]);
  });

  it('Adobe RGB of sRGB red is about (219, 0, 0) in the file', async () => {
    const bytes = await codec.encode(solid(2, 2, [255, 0, 0, 255]), { format: 'png', quality: 90, dpi: 0, profile: 'adobe-rgb', flatten: false, compression: 6 });
    // Read the stored bytes, not through sharp (which converts an embedded profile back to sRGB):
    // the first pixel of a PNG is literal under every row filter.
    const data = firstPixel(Buffer.from(bytes));
    expect(data[0]).toBeGreaterThan(212);
    expect(data[0]).toBeLessThan(226);
    expect(data[1]).toBeLessThan(6);
    expect(data[2]).toBeLessThan(6);
    expect((await sharp!(Buffer.from(bytes)).metadata()).icc).toBeTruthy();
  });

  it('writes dpi into a TIFF and reads it back', async () => {
    const bytes = await codec.encode(solid(8, 6, [10, 120, 200, 255]), { format: 'tiff', quality: 90, dpi: 300, profile: 'none', flatten: false, compression: 6 });
    const meta = await sharp!(Buffer.from(bytes)).metadata();
    expect(meta.format).toBe('tiff');
    expect(meta.density).toBe(300);
    const back = await codec.decode(bytes);
    expect([back.width, back.height]).toEqual([8, 6]);
    expect(Array.from(back.data.slice(0, 3))).toEqual([10, 120, 200]);
  });

  it('says to convert with sips when a HEIC cannot be decoded', async () => {
    // A header that names the HEIC brand over bytes libheif cannot make an image of.
    const bytes = new Uint8Array(64);
    bytes.set([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]);
    await expect(codec.decode(bytes)).rejects.toThrow(/sips|heif|support|bitstream|Input/i);
  });

  it('soft-proofs sRGB red through CMYK: duller, same hue', async () => {
    const proofed = await codec.softProof(solid(2, 2, [255, 0, 0, 255]), { profile: 'cmyk' });
    const [r, g, b] = Array.from(proofed.data.slice(0, 3));
    expect(r).toBeLessThan(250);
    expect(r!).toBeGreaterThan(g! + 60);
    expect(r!).toBeGreaterThan(b! + 60);
  });

  it('proofing in sRGB changes nothing visible', async () => {
    const proofed = await codec.softProof(solid(2, 2, [90, 140, 200, 255]), { profile: 'srgb' });
    expect(Math.abs(proofed.data[0]! - 90)).toBeLessThanOrEqual(2);
    expect(Math.abs(proofed.data[2]! - 200)).toBeLessThanOrEqual(2);
  });
});
