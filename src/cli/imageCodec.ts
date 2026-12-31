/**
 * The headless host's `assets.codec` (see `packages/runtime/src/builtins/image/codec.ts`):
 * TIFF/HEIF decode, encode with dpi and ICC, and soft-proof, all through sharp.
 *
 * sharp ships three ICC profiles (srgb, p3, cmyk). Adobe RGB (1998) is not one
 * of them, so it is built here as a small matrix/TRC profile (its published
 * primaries adapted to D50, gamma 563/256) and written once to the temp folder,
 * since sharp takes a profile by path.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ImageCodec, EncodeOptions, SoftProofOptions } from '../../packages/runtime/src/builtins/image/codec.js';
import type { ImagePixels } from '../../packages/contracts/src/index.js';
import { isMarkup, noteRead, noteUntracked, SVG_REASON } from './nodeFiles.js';
import { createSharpKernels } from './sharpKernels.js';

import { requireSharp } from '../../server/src/runtime/sharp.js';
import type { SharpFactory } from '../../server/src/runtime/sharp.js';

const loadSharp = (): Promise<SharpFactory> =>
  requireSharp(() => 'cascade: this needs sharp, whose native binary is not installed (npm install sharp)');

// ------------------------------------------------------------- Adobe RGB profile

function s15(value: number): number {
  return Math.round(value * 65536);
}

/** A v2 display profile: three XYZ colourants, one gamma, a D50 white point. */
function matrixProfile(description: string, colourants: readonly (readonly [number, number, number])[], gamma: number): Buffer {
  const text = (value: string) => Buffer.from(`${value}\0`, 'ascii');
  const pad4 = (buffer: Buffer) => Buffer.concat([buffer, Buffer.alloc((4 - (buffer.length % 4)) % 4)]);
  const xyz = (x: number, y: number, z: number) => {
    const out = Buffer.alloc(20);
    out.write('XYZ ', 0, 'ascii');
    out.writeInt32BE(s15(x), 8);
    out.writeInt32BE(s15(y), 12);
    out.writeInt32BE(s15(z), 16);
    return out;
  };
  const curve = () => {
    const out = Buffer.alloc(16);
    out.write('curv', 0, 'ascii');
    out.writeUInt32BE(1, 8);
    out.writeUInt16BE(Math.round(gamma * 256), 12);
    return out;
  };
  const desc = () => {
    const ascii = text(description);
    const out = Buffer.alloc(12 + ascii.length + 4 + 4 + 2 + 1 + 67);
    out.write('desc', 0, 'ascii');
    out.writeUInt32BE(ascii.length, 8);
    ascii.copy(out, 12);
    return out;
  };
  const cprt = () => Buffer.concat([Buffer.from('text\0\0\0\0', 'ascii'), text('No copyright, use freely')]);
  const tags: [string, Buffer][] = [
    ['desc', pad4(desc())],
    ['cprt', pad4(cprt())],
    ['wtpt', xyz(0.9642, 1, 0.8249)],
    ['rXYZ', xyz(...colourants[0]!)],
    ['gXYZ', xyz(...colourants[1]!)],
    ['bXYZ', xyz(...colourants[2]!)],
  ];
  const shared = pad4(curve());
  const curves = ['rTRC', 'gTRC', 'bTRC'];
  const tableSize = 4 + (tags.length + curves.length) * 12;
  let offset = 128 + tableSize;
  const table = Buffer.alloc(tableSize);
  table.writeUInt32BE(tags.length + curves.length, 0);
  let slot = 4;
  const body: Buffer[] = [];
  for (const [signature, data] of tags) {
    table.write(signature, slot, 'ascii');
    table.writeUInt32BE(offset, slot + 4);
    table.writeUInt32BE(data.length, slot + 8);
    slot += 12;
    offset += data.length;
    body.push(data);
  }
  // The three curves share one block of data.
  for (const signature of curves) {
    table.write(signature, slot, 'ascii');
    table.writeUInt32BE(offset, slot + 4);
    table.writeUInt32BE(shared.length, slot + 8);
    slot += 12;
  }
  body.push(shared);
  const header = Buffer.alloc(128);
  header.writeUInt32BE(128 + tableSize + body.reduce((sum, part) => sum + part.length, 0), 0);
  header.writeUInt32BE(0x02100000, 8);
  header.write('mntr', 12, 'ascii');
  header.write('RGB ', 16, 'ascii');
  header.write('XYZ ', 20, 'ascii');
  header.writeUInt16BE(2024, 24);
  header.writeUInt16BE(1, 26);
  header.writeUInt16BE(1, 28);
  header.write('acsp', 36, 'ascii');
  header.writeInt32BE(s15(0.9642), 68);
  header.writeInt32BE(s15(1), 72);
  header.writeInt32BE(s15(0.8249), 76);
  return Buffer.concat([header, table, ...body]);
}

function adobeRgbProfile(): Buffer {
  return matrixProfile(
    'Adobe RGB (1998)',
    [[0.60974, 0.31111, 0.01947], [0.20528, 0.62567, 0.06087], [0.14919, 0.06322, 0.74457]],
    563 / 256,
  );
}

let adobePath: string | undefined;

/** A profile name sharp knows, or the temp path of the generated Adobe RGB, or a given `.icc` path. */
function profileArgument(profile: string): string {
  if (profile === 'srgb' || profile === 'p3' || profile === 'cmyk') return profile;
  if (profile === 'adobe-rgb') {
    if (!adobePath || !fs.existsSync(adobePath)) {
      adobePath = path.join(os.tmpdir(), `cascade-adobe-rgb-1998-v1.icc`);
      if (!fs.existsSync(adobePath)) fs.writeFileSync(adobePath, adobeRgbProfile());
    }
    return adobePath;
  }
  noteRead('content', profile);
  return profile;
}

// ------------------------------------------------------------- the codec

function rawInput(pixels: ImagePixels): Buffer {
  return Buffer.from(pixels.data.buffer, pixels.data.byteOffset, pixels.data.byteLength);
}

async function toPixels(image: import('sharp').Sharp): Promise<ImagePixels> {
  const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength) };
}

/**
 * HEVC HEIC on macOS: the system decoder (`sips`) writes a PNG. sips applies the
 * orientation to the pixels itself, so the PNG is read WITHOUT autoOrient (a
 * second turn would flip orientation 3). Returns null off macOS or when sips fails.
 */
async function decodeHeicWithSips(sharp: typeof import('sharp').default, bytes: Uint8Array): Promise<ImagePixels | null> {
  if (process.platform !== 'darwin') return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-heic-'));
  const input = path.join(dir, 'in.heic');
  const output = path.join(dir, 'out.png');
  try {
    fs.writeFileSync(input, bytes);
    await promisify(execFile)('/usr/bin/sips', ['-s', 'format', 'png', input, '--out', output], { timeout: 60_000 });
    return await toPixels(sharp(fs.readFileSync(output), { limitInputPixels: false }).toColourspace('srgb'));
  } catch {
    return null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function createImageCodec(): ImageCodec {
  return {
    kernels: createSharpKernels(loadSharp),
    async decode(bytes) {
      if (isMarkup(bytes)) noteUntracked(SVG_REASON);
      const sharp = await loadSharp();
      // autoOrient: the file's EXIF orientation, applied here once and not again.
      try {
        return await toPixels(sharp(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), { limitInputPixels: false }).autoOrient().toColourspace('srgb'));
      } catch (error) {
        // sharp's bundled libheif has no HEVC decoder (patents): a .heic from a phone reads its header and fails here.
        const brand = Buffer.from(bytes.subarray(8, 12)).toString('latin1');
        if (/^(heic|heix|heim|heis|hevc|hevx)$/.test(brand) && /heif|decoder|seek/i.test((error as Error).message)) {
          noteUntracked('sips, the system HEIC decoder');
          const viaSips = await decodeHeicWithSips(sharp, bytes);
          if (viaSips) return viaSips;
          throw new Error('this HEIC uses HEVC, which this build cannot decode; convert it to JPEG or PNG elsewhere first. Beware orientation 3 (rotated 180 degrees): `sips` writes upright pixels but keeps the orientation 3 tag, so Cascade would turn the picture a second time; clear the orientation tag after converting');
        }
        throw error;
      }
    },

    async encode(pixels, options: EncodeOptions) {
      const sharp = await loadSharp();
      let image = sharp(rawInput(pixels), { raw: { width: pixels.width, height: pixels.height, channels: 4 } });
      if (options.flatten || options.format === 'jpeg') image = image.flatten({ background: '#ffffff' });
      if (options.profile === 'cmyk') image = image.toColourspace('cmyk');
      if (options.profile !== 'none') image = image.withIccProfile(profileArgument(options.profile));
      if (options.dpi > 0) image = image.withDensity(options.dpi);
      switch (options.format) {
        case 'png':
          return new Uint8Array(await image.png({ compressionLevel: Math.max(0, Math.min(9, Math.round(options.compression))) }).toBuffer());
        case 'jpeg':
          return new Uint8Array(await image.jpeg({ quality: options.quality, mozjpeg: options.optimise === true }).toBuffer());
        case 'webp':
          return new Uint8Array(await image.webp({ quality: options.quality }).toBuffer());
        case 'avif':
          return new Uint8Array(await image.avif({ quality: options.quality }).toBuffer());
        case 'tiff':
          return new Uint8Array(await image.tiff({ compression: 'lzw', predictor: 'horizontal', resolutionUnit: 'inch' }).toBuffer());
      }
    },

    async softProof(pixels, options: SoftProofOptions) {
      const sharp = await loadSharp();
      // Into the print space with its profile attached, then read back as sRGB.
      const profile = profileArgument(options.profile);
      let image = sharp(rawInput(pixels), { raw: { width: pixels.width, height: pixels.height, channels: 4 } }).flatten({ background: '#ffffff' });
      if (options.profile === 'cmyk') image = image.toColourspace('cmyk');
      const proofed = await image.withIccProfile(profile).tiff({ compression: 'none' }).toBuffer();
      return toPixels(sharp(proofed).toColourspace('srgb'));
    },
  };
}
