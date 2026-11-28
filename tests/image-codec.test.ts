/**
 * The headless host's sharp codec (round 3, 26 Nov): orientation, ICC, dpi,
 * TIFF. Skipped where sharp's native binary is missing.
 */
import fs from 'node:fs';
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

  it('warns about orientation 3 when a HEIC cannot be decoded, and does not advise sips as the fix', async () => {
    // A header that names the HEIC brand over bytes libheif cannot make an image of.
    const bytes = new Uint8Array(64);
    bytes.set([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]);
    const error = await codec.decode(bytes).then(() => null, (caught: Error) => caught);
    expect(error).toBeTruthy();
    // sharp's message varies by build; the advice only appears when libheif names the decoder.
    if (/HEVC/.test(error!.message)) {
      expect(error!.message).toMatch(/orientation 3/);
      expect(error!.message).not.toMatch(/sips -s format jpeg/);
    }
  });

  const phoneHeic = '/Users/marcus/Documents/Cascade/cloud-journal/data/dl/observatory-downloads/b9c09e4d-bd84-48f8-978b-c7c637a7819b/2026-08-04 08.54.13_e67c0603.heic';
  it.skipIf(process.platform !== 'darwin' || !fs.existsSync(phoneHeic))('decodes a phone HEVC HEIC through sips on macOS', async () => {
    const pixels = await codec.decode(new Uint8Array(fs.readFileSync(phoneHeic)));
    expect([pixels.width, pixels.height]).toEqual([4032, 3024]);
  }, 60_000);

  /** A noisy picture: quality changes its size only when there is detail to lose. */
  function noisy(width: number, height: number): ImagePixels {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      data[i * 4] = (i * 7919) % 256;
      data[i * 4 + 1] = (i * 104729) % 256;
      data[i * 4 + 2] = (i * 1299709) % 256;
      data[i * 4 + 3] = 255;
    }
    return { width, height, data };
  }
  const base = { quality: 90, dpi: 0, profile: 'none' as const, flatten: false, compression: 6 };

  it.each(['jpeg', 'webp', 'avif'] as const)('%s: quality changes the size, the format is right', async (format) => {
    const picture = noisy(64, 64);
    const low = await codec.encode(picture, { ...base, format, quality: 20 });
    const high = await codec.encode(picture, { ...base, format, quality: 95 });
    expect((await sharp!(Buffer.from(low)).metadata()).format).toBe(format === 'jpeg' ? 'jpeg' : format === 'webp' ? 'webp' : 'heif');
    expect(high.byteLength).toBeGreaterThan(low.byteLength);
  });

  it('jpeg: plain by default is at least 3x faster than the optimise opt-in (budget guard, a ratio so load cannot flake it)', async () => {
    const picture = noisy(1500, 1000);
    const timeIt = async (optimise: boolean) => {
      await codec.encode(picture, { ...base, format: 'jpeg', optimise });
      const start = performance.now();
      const bytes = await codec.encode(picture, { ...base, format: 'jpeg', optimise });
      return { ms: performance.now() - start, bytes };
    };
    const plain = await timeIt(false);
    const optimised = await timeIt(true);
    const defaulted = await codec.encode(picture, { ...base, format: 'jpeg' });
    expect(defaulted.byteLength).toBe(plain.bytes.byteLength);
    expect(optimised.bytes.byteLength).toBeLessThan(plain.bytes.byteLength);
    expect(plain.ms * 3).toBeLessThan(optimised.ms);
  }, 60_000);

  it('jpeg: dpi is written and read back', async () => {
    const bytes = await codec.encode(solid(8, 8, [90, 90, 90, 255]), { ...base, format: 'jpeg', dpi: 240 });
    expect((await sharp!(Buffer.from(bytes)).metadata()).density).toBe(240);
  });

  it.each(['jpeg', 'webp', 'tiff', 'avif'] as const)('%s: an Adobe RGB profile is embedded', async (format) => {
    const bytes = await codec.encode(solid(8, 8, [200, 80, 40, 255]), { ...base, format, profile: 'adobe-rgb' });
    expect((await sharp!(Buffer.from(bytes)).metadata()).icc).toBeTruthy();
    const none = await codec.encode(solid(8, 8, [200, 80, 40, 255]), { ...base, format, profile: 'none' });
    expect((await sharp!(Buffer.from(none)).metadata()).icc).toBeFalsy();
  });

  it('tiff: quality is accepted and the pixels survive losslessly', async () => {
    const picture = noisy(16, 16);
    const bytes = await codec.encode(picture, { ...base, format: 'tiff', quality: 10 });
    const back = await codec.decode(bytes);
    expect(Array.from(back.data.slice(0, 16))).toEqual(Array.from(picture.data.slice(0, 16)));
  });

  /** A 4x2 picture, red top-left corner, in the given format with an EXIF orientation. */
  async function oriented(format: 'avif' | 'png', orientation: number): Promise<Uint8Array> {
    const raw = Buffer.alloc(4 * 2 * 3, 255);
    raw.set([255, 0, 0], 0);
    const image = sharp!(raw, { raw: { width: 4, height: 2, channels: 3 } }).withMetadata({ orientation });
    return new Uint8Array(format === 'avif' ? await image.avif({ quality: 100, lossless: true }).toBuffer() : await image.png().toBuffer());
  }
  const redAt = (pixels: ImagePixels): { x: number; y: number } => {
    for (let i = 0; i < pixels.width * pixels.height; i++) {
      if (pixels.data[i * 4]! > 200 && pixels.data[i * 4 + 1]! < 80) return { x: i % pixels.width, y: Math.floor(i / pixels.width) };
    }
    return { x: -1, y: -1 };
  };

  it('AVIF orientation 3 turns once: the top-left corner lands bottom-right', async () => {
    const pixels = await codec.decode(await oriented('avif', 3));
    expect([pixels.width, pixels.height]).toEqual([4, 2]);
    expect(redAt(pixels)).toEqual({ x: 3, y: 1 });
  });

  it('AVIF orientation 6 turns once: 90 degrees clockwise, so the corner lands top-right of a 2x4', async () => {
    const pixels = await codec.decode(await oriented('avif', 6));
    expect([pixels.width, pixels.height]).toEqual([2, 4]);
    expect(redAt(pixels)).toEqual({ x: 1, y: 0 });
  });

  it('a P3-tagged picture decodes into sRGB: values come back where they went in', async () => {
    const encoded = await codec.encode(solid(4, 4, [220, 90, 60, 255]), { ...base, format: 'png', profile: 'p3' });
    // Stored in P3, the numbers differ from the sRGB ones.
    const stored = firstPixel(Buffer.from(encoded));
    expect(Math.abs(stored[0]! - 220) + Math.abs(stored[1]! - 90) + Math.abs(stored[2]! - 60)).toBeGreaterThan(6);
    const back = await codec.decode(encoded);
    expect(Math.abs(back.data[0]! - 220)).toBeLessThanOrEqual(3);
    expect(Math.abs(back.data[1]! - 90)).toBeLessThanOrEqual(3);
    expect(Math.abs(back.data[2]! - 60)).toBeLessThanOrEqual(3);
  });

  it('Export Batch writes each image with the node props through a fake context', async () => {
    const { executeExportBatch } = await import('../packages/runtime/src/builtins/image/libraryOut.js');
    const kept = new Map<string, ImagePixels>([['a/one.png', solid(8, 8, [10, 20, 30, 255])], ['a/two.png', solid(6, 4, [200, 100, 0, 255])]]);
    const writes = new Map<string, Uint8Array>();
    const outputs: Record<string, unknown> = {};
    const context = {
      nodeId: 'batch',
      signal: undefined,
      inputs: { images: [{ path: 'a/one.png' }, { path: 'a/two.png' }], list: undefined },
      props: { folder: 'out/', pattern: '{name}-{n:2}', format: 'jpeg', quality: 80, dpi: 144, icc: 'adobe-rgb', flatten: false, compression: 6 },
      capabilities: {
        assets: { codec, imagePixels: (ref: { path: string }) => kept.get(ref.path) },
        files: { write: async (target: string, bytes: Uint8Array) => { writes.set(target, bytes); } },
      },
      outputs: { list: { set: (value: unknown) => { outputs.list = value; } }, count: { set: (value: unknown) => { outputs.count = value; } } },
    };
    await executeExportBatch(context as never);
    expect(outputs.list).toEqual(['out/one-01.jpg', 'out/two-02.jpg']);
    expect(outputs.count).toBe(2);
    const meta = await sharp!(Buffer.from(writes.get('out/two-02.jpg')!)).metadata();
    expect([meta.format, meta.width, meta.height, meta.density]).toEqual(['jpeg', 6, 4, 144]);
    expect(meta.icc).toBeTruthy();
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
