/**
 * `cascade/io`'s local transport — the filesystem instead of `/api/media`.
 *
 * The page reads and writes project files over HTTP because that is the only
 * door it has. A headless run has the directory itself, so this installs the
 * same two operations against it, and a node that imports `loadBitmap` or
 * `saveImage` never learns which host it got.
 *
 * It deliberately keeps the server route's two rules rather than relaxing them
 * offline, because a node must behave identically under both hosts:
 *
 *  - writes are confined to `.cascade-cache/`, since a node's output is derived
 *    data a re-cook reproduces and does not belong beside the source material;
 *  - a written filename is content-addressed, so one node writing to a fixed
 *    name for two different inputs does not silently hand on the wrong pixels.
 *
 * Both are copied from `server/src/routes/media.ts`, which is where the reasons
 * are written out at length.
 *
 * **Images between nodes.** An image a node stores from a canvas
 * (`saveImage`, `cascade/image`'s `writeImage`) is an intermediate: it arrives
 * as pixels through `keep`, named by a hash of those pixels. In a run that
 * keeps pixels (`installProjectIo(project, { resident: true })`, which `cascade
 * run` and `render` use) the pixels stay in memory and the next node in the
 * process reads them back without a file or a decode (`pixels`); the PNG is
 * written behind, at zlib level 1, off the main thread. The path is a file by
 * the time anything reads it from disk: `read` waits for it,
 * `settleProjectImages` waits for all of them (before a Python stage, at the
 * end of a run), and `copyImageFile` writes a run's saved outputs straight from
 * the pixels at full compression. Without residency `keep` encodes at once.
 */
import crypto from 'node:crypto';
import { digestHex } from '../../server/src/hash.js';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ImagePixels, IoBridge } from '../../server/src/runtime/io.js';
import { installIoBridge } from '../../server/src/runtime/io.js';
import { loadSharp } from '../../server/src/runtime/sharp.js';
import type { ProjectRoot } from '../../server/src/project.js';
import { noteRead } from './nodeFiles.js';
import { writeFileAtomic } from '../../server/src/atomicWrite.js';

const CACHE_DIR = '.cascade-cache';

/** `.cascade-cache/logo.png` -> `.cascade-cache/logo.<hash>.png` */
export function contentAddressed(relative: string, body: Uint8Array): string {
  return addressed(relative, digestHex(body, 'sha1', 12));
}

/** The same name, addressed by the pixels rather than by one encoding of them. */
export function pixelAddressed(relative: string, pixels: ImagePixels): string {
  const head = `${pixels.width}x${pixels.height}\0`;
  const { data } = pixels;
  if (data.byteLength <= HASH_CHUNK) return addressed(relative, crypto.createHash('sha1').update(head).update(data).digest('hex').slice(0, 12));
  // A big image: the digest of its chunks' digests, so the async form can hash the chunks side by side.
  const outer = crypto.createHash('sha1').update(head);
  for (let at = 0; at < data.byteLength; at += HASH_CHUNK) outer.update(crypto.createHash('sha1').update(chunkOf(data, at)).digest());
  return addressed(relative, outer.digest('hex').slice(0, 12));
}

/**
 * Chunk size of the pixel digest. A 32 MB (8 MP) image is 8 chunks: sha1 over
 * the whole is about 12-19 ms on the main thread, over eight chunks on the
 * thread pool about 4 ms (round 5, "overhead"). Fixed, so a name never depends
 * on the machine's cores.
 */
const HASH_CHUNK = 4 * 1024 * 1024;

const chunkOf = (data: Uint8ClampedArray, at: number): Uint8Array<ArrayBuffer> =>
  new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset + at, Math.min(HASH_CHUNK, data.byteLength - at));

/** {@link pixelAddressed}, same name, with a big image's chunks hashed on the thread pool rather than the main thread. */
export async function pixelAddressedAsync(relative: string, pixels: ImagePixels): Promise<string> {
  const { data } = pixels;
  if (data.byteLength <= HASH_CHUNK) {
    // One digest over head and pixels, as `pixelAddressed` takes it, but on the thread
    // pool: a 900x600 working image was 13.5% of the main thread in a 7,808-node
    // cook (round 11, field-pulse-logo lane2). The copy is a memcpy, far cheaper than sha1.
    const head = Buffer.from(`${pixels.width}x${pixels.height}\0`, 'latin1');
    const whole = new Uint8Array(head.byteLength + data.byteLength);
    whole.set(head, 0);
    whole.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), head.byteLength);
    return addressed(relative, Buffer.from(await crypto.subtle.digest('SHA-1', whole)).toString('hex').slice(0, 12));
  }
  const parts: Promise<ArrayBuffer>[] = [];
  for (let at = 0; at < data.byteLength; at += HASH_CHUNK) parts.push(crypto.subtle.digest('SHA-1', chunkOf(data, at)));
  const outer = crypto.createHash('sha1').update(`${pixels.width}x${pixels.height}\0`);
  for (const part of await Promise.all(parts)) outer.update(new Uint8Array(part));
  return addressed(relative, outer.digest('hex').slice(0, 12));
}

function addressed(relative: string, hash: string): string {
  const directory = path.posix.dirname(relative);
  const name = path.posix.basename(relative);
  const [stem, ...rest] = name.split('.');
  const tail = rest.length ? `.${rest.join('.')}` : '';
  return path.posix.join(directory, `${stem}.${hash}${tail}`);
}

/**
 * How an intermediate PNG is written. Measured on a 1024² RGBA filter
 * intermediate (round 2, 7 Nov): Skia's default encoder 157 ms, sharp at level
 * 1 26 ms for a file about 1.8x larger. An intermediate is read once by the
 * next node and re-made by a re-cook, so the time is worth more than the bytes.
 */
const INTERMEDIATE_PNG = { level: 1, adaptiveFiltering: false } as const;

/**
 * How a run's saved outputs are written: the default zlib level with adaptive
 * filtering, within 3% of Skia's size (1,024 vs 999 KB on a field-logo frame)
 * in 77 ms rather than 168.
 */
const FINAL_PNG = { level: 6, adaptiveFiltering: true } as const;

type PngOptions = { readonly level: number; readonly adaptiveFiltering: boolean };

/**
 * Lossless PNG bytes for pixels. sharp when it loads, which encodes on its own
 * threads; otherwise the installed canvas's encoder, which has no level to set
 * but is still lossless. Throws only when neither exists.
 */
async function encodePixelsPng(pixels: ImagePixels, options: PngOptions = INTERMEDIATE_PNG): Promise<Uint8Array> {
  const sharp = await loadSharp();
  if (sharp) {
    const raw = Buffer.from(pixels.data.buffer, pixels.data.byteOffset, pixels.data.byteLength);
    return sharp(raw, { raw: { width: pixels.width, height: pixels.height, channels: 4 } })
      .png({ compressionLevel: options.level, adaptiveFiltering: options.adaptiveFiltering })
      .toBuffer();
  }
  const Canvas = (globalThis as { OffscreenCanvas?: new (w: number, h: number) => OffscreenCanvas }).OffscreenCanvas;
  const Data = (globalThis as { ImageData?: typeof ImageData }).ImageData;
  if (!Canvas || !Data) throw new Error('cascade/io: cannot encode a PNG here (neither sharp nor a canvas is installed)');
  const canvas = new Canvas(pixels.width, pixels.height);
  canvas.getContext('2d')!.putImageData(new Data(pixels.data as Uint8ClampedArray<ArrayBuffer>, pixels.width, pixels.height), 0, 0);
  return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
}

/** Write a file whole or not at all: render workers share one cache, and a
 *  reader must never open another process's half-written PNG. */
const writeWhole = (full: string, data: Uint8Array): Promise<void> => writeFileAtomic(full, data, { makeDirectory: true });

/**
 * Pixel bytes held in memory per project before the oldest images whose file
 * is already written are let go. 512 MB is 128 images at 1024²: several
 * frames of a long filter chain, so a node reading its input always finds it.
 */
const RESIDENT_BUDGET_BYTES = 512 * 1024 * 1024;

interface HeldImage {
  readonly pixels: ImagePixels;
  /** Settles when the file is on disk; rejects with the write's error. */
  readonly written: Promise<void>;
  done: boolean;
}

/** The images one project's run holds in memory, newest last. */
export class ResidentImages {
  private readonly held = new Map<string, HeldImage>();
  private bytes = 0;
  /** Files written behind, for a test or a trace. */
  encodes = 0;

  constructor(private readonly project: ProjectRoot, private readonly budget = RESIDENT_BUDGET_BYTES) {}

  /** Hold the pixels, start the write behind, return the path at once. */
  keep(relative: string, pixels: ImagePixels, address?: string): string {
    const target = address ?? pixelAddressed(relative, pixels);
    const known = this.held.get(target);
    if (known) {
      this.touch(target, known);
      return target;
    }
    const full = this.project.resolve(target);
    const entry: HeldImage = {
      pixels,
      done: false,
      written: (async () => {
        // The same pixels from an earlier frame or run are already a file.
        if (existsSync(full)) return;
        this.encodes += 1;
        await writeWhole(full, await encodePixelsPng(pixels, INTERMEDIATE_PNG));
      })(),
    };
    // A failed write is reported where the file is needed (settle, read),
    // never as an unhandled rejection in between.
    entry.written.then(() => { entry.done = true; this.trim(); }, () => { entry.done = true; });
    this.held.set(target, entry);
    this.bytes += pixels.data.byteLength;
    this.trim();
    return target;
  }

  /** The pixels behind a path, while held. */
  pixels(relative: string): ImagePixels | undefined {
    const entry = this.held.get(relative);
    if (!entry) return undefined;
    this.touch(relative, entry);
    return entry.pixels;
  }

  /** Resolve when `relative` (or every held image) is a whole file. */
  async settle(relative?: string): Promise<void> {
    if (relative !== undefined) {
      await this.held.get(relative)?.written;
      return;
    }
    await Promise.all([...this.held.values()].filter((entry) => !entry.done).map((entry) => entry.written));
  }

  private touch(key: string, entry: HeldImage): void {
    this.held.delete(key);
    this.held.set(key, entry);
  }

  /** Let the oldest written images go until under budget; a pending one stays. */
  private trim(): void {
    if (this.bytes <= this.budget) return;
    for (const [key, entry] of this.held) {
      if (this.bytes <= this.budget) break;
      if (!entry.done) continue;
      this.held.delete(key);
      this.bytes -= entry.pixels.data.byteLength;
    }
  }
}

/** Per project root: the store of the run that keeps pixels, while it runs. */
const residentStores = new Map<string, ResidentImages>();

/** The project's resident store, when a run installed one. */
export function residentImages(project: Pick<ProjectRoot, 'root'>): ResidentImages | undefined {
  return residentStores.get(project.root);
}

/**
 * Every image the project's run is still writing, written. The barrier before
 * anything reads cache files from disk: a Python stage, a copy, the end of a
 * run. Free when nothing is pending or no run keeps pixels.
 */
export async function settleProjectImages(project: Pick<ProjectRoot, 'root'>): Promise<void> {
  await residentImages(project)?.settle();
}

/**
 * Copy an image a node wrote to where a run saves it. Held pixels are encoded
 * straight to the destination at full compression ({@link FINAL_PNG}), so a
 * saved output is never the level-1 intermediate and never waits for it.
 */
export async function copyImageFile(
  project: Pick<ProjectRoot, 'root' | 'resolveMedia'>,
  relative: string,
  destination: string,
): Promise<void> {
  const clean = relative.replace(/^\.?\//, '');
  const store = residentImages(project);
  const pixels = /\.png$/i.test(clean) ? store?.pixels(clean) : undefined;
  if (pixels) {
    const bytes = await encodePixelsPng(pixels, FINAL_PNG);
    // The node's cache entry holds a copy of this image: keep the final file beside it for the next hit.
    const from = path.resolve(project.root, clean);
    const entryCopy = cachedCopies.get(from);
    // The cache entry may be written after this save: it then picks the file up from here.
    if (!entryCopy) savedFinals.set(from, destination);
    await Promise.all([writeWhole(destination, bytes), entryCopy ? writeWhole(`${entryCopy}${FINAL_SIDECAR}`, bytes).catch(() => {}) : undefined]);
    return;
  }
  await store?.settle(clean);
  const source = project.resolveMedia(clean);
  // A cache hit, or an image let go over the resident budget (which depends on timing under
  // parallel nodes), has no pixels in hand, only the stored intermediate (level 1).
  // Saved at the same settings as a computed output, the file is the same bytes
  // and a quarter of the size; a file written at any other level is copied.
  if (/\.png$/i.test(clean) && await isFastEncodedPng(source)) {
    // The final-encoded file is kept beside the cache entry's file, so the next
    // hit copies it instead of encoding again. Only files inside an entry get one.
    const sidecar = /\.cache[\\/].+[\\/]files[\\/]/.test(source) ? `${source}${FINAL_SIDECAR}` : undefined;
    if (sidecar && await sidecarIsFresh(sidecar, source)) {
      await fs.copyFile(sidecar, destination);
      return;
    }
    const sharp = await loadSharp();
    if (sharp) {
      try {
        const { data, info } = await sharp(source).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        const pixels = { width: info.width, height: info.height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength) };
        const bytes = await encodePixelsPng(pixels, FINAL_PNG);
        encodeStats.final += 1;
        await Promise.all([writeWhole(destination, bytes), sidecar ? writeWhole(sidecar, bytes).catch(() => {}) : undefined]);
        return;
      } catch {
        // Not a PNG sharp can read: copied as it is.
      }
    }
  }
  await fs.copyFile(source, destination);
}

/** Suffix of the final-encoded copy kept beside a cached file; names the encoder settings (level 6, adaptive). */
const FINAL_SIDECAR = '.final-l6a.png';

/** Where the cache store copied a working image to (absolute from, absolute to), so a save can keep its final file there. */
const cachedCopies = new Map<string, string>();
const savedFinals = new Map<string, string>();
export async function noteCachedCopy(from: string, to: string): Promise<void> {
  const key = path.resolve(from);
  cachedCopies.set(key, to);
  const saved = savedFinals.get(key);
  if (!saved) return;
  savedFinals.delete(key);
  await fs.copyFile(saved, `${to}${FINAL_SIDECAR}`).catch(() => {});
}

/** Final encodes done by hit re-encodes, for a test: a second hit must not add one. */
export const encodeStats = { final: 0 };

async function sidecarIsFresh(sidecar: string, source: string): Promise<boolean> {
  try {
    const [a, b] = await Promise.all([fs.stat(sidecar), fs.stat(source)]);
    return a.size > 0 && a.mtimeMs >= b.mtimeMs;
  } catch {
    return false;
  }
}

/**
 * True when a PNG's zlib stream was written at the fastest setting, which is how
 * {@link INTERMEDIATE_PNG} files are made (8-bit RGBA only). Reads the header bytes of the first
 * IDAT chunk (FLEVEL, bits 6-7 of the second zlib byte, is 0 for level 0-1).
 */
export async function isFastEncodedPng(file: string): Promise<boolean> {
  let handle;
  try {
    handle = await fs.open(file, 'r');
    const head = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    // Ours are 8-bit RGBA (IHDR depth 8, colour type 6); anything else is a user's file.
    if (bytesRead < 34 || head[24] !== 8 || head[25] !== 6) return false;
    let offset = 8;
    while (offset + 10 <= bytesRead) {
      const length = head.readUInt32BE(offset);
      if (head.toString('latin1', offset + 4, offset + 8) === 'IDAT') return (head[offset + 9]! >> 6) === 0;
      offset += 12 + length;
    }
    return false;
  } catch {
    return false;
  } finally {
    await handle?.close();
  }
}

/** The headless bridge always takes pixels. */
export type HeadlessIoBridge = IoBridge & Required<Pick<IoBridge, 'keep' | 'pixels'>>;

/** The bridge itself, so a test can drive it without installing anything. */
export function createIoBridge(project: ProjectRoot): HeadlessIoBridge {
  const confined = (relative: string): string => {
    const clean = relative.replace(/^\.?\//, '');
    if (!clean.startsWith(`${CACHE_DIR}/`)) {
      throw new Error(`cascade/io: writes are confined to ${CACHE_DIR}/ — got ${clean}`);
    }
    return clean;
  };
  const bridge: HeadlessIoBridge = {
    /** An intermediate image: held in memory when the run keeps pixels, else a fast PNG now. */
    async keep(relative: string, pixels: ImagePixels): Promise<string> {
      const clean = confined(relative);
      if (!pixels.width || !pixels.height) throw new Error(`cascade/io: refusing to store an empty image to ${clean}`);
      const target = await pixelAddressedAsync(clean, pixels);
      const store = residentImages(project);
      if (store) return store.keep(clean, pixels, target);
      const full = project.resolve(target);
      if (!existsSync(full)) await writeWhole(full, await encodePixelsPng(pixels, INTERMEDIATE_PNG));
      return target;
    },

    pixels(relative: string): ImagePixels | undefined {
      return residentImages(project)?.pixels(relative.replace(/^\.?\//, ''));
    },

    async read(relative: string): Promise<Uint8Array> {
      // `raw` and the resize options are a service of the media route, for a
      // browser that wants a smaller copy over the wire. Offline there is no
      // wire: a node gets the file.
      // An absolute path is a file on this machine, read as it is: stripping
      // its leading slash made `<project>/Users/...` and a doubled-path ENOENT.
      // Reads only; writes stay confined to the cache directory.
      const absolute = path.isAbsolute(relative);
      const clean = absolute ? relative : relative.replace(/^\.?\//, '');
      const full = absolute ? path.normalize(relative) : project.resolveMedia(clean);
      try {
        if (!absolute) await residentImages(project)?.settle(clean);
        noteRead('content', full);
        return await fs.readFile(full);
      } catch (error) {
        throw new Error(`cascade/io: cannot load ${relative} — ${error instanceof Error ? error.message : error}`);
      }
    },

    async write(relative: string, data: Uint8Array): Promise<string> {
      const clean = confined(relative);
      if (!data.byteLength) throw new Error(`cascade/io: refusing to write an empty file to ${clean}`);
      const target = contentAddressed(clean, data);
      await writeWhole(project.resolve(target), data);
      return target;
    },
  };
  return bridge;
}

/**
 * Install it for the duration of a run. Returns the disposer. With
 * `resident`, images between nodes stay in memory and are written behind;
 * the disposer stops keeping new ones (writes already started finish, and
 * `settleProjectImages` before disposing waits for them).
 */
export function installProjectIo(project: ProjectRoot, options: { resident?: boolean } = {}): () => void {
  let removeStore = () => {};
  if (options.resident) {
    const store = new ResidentImages(project);
    const previous = residentStores.get(project.root);
    residentStores.set(project.root, store);
    removeStore = () => {
      if (residentStores.get(project.root) !== store) return;
      if (previous) residentStores.set(project.root, previous);
      else residentStores.delete(project.root);
    };
  }
  const removeBridge = installIoBridge(createIoBridge(project));
  return () => {
    removeBridge();
    removeStore();
  };
}
