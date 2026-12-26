/**
 * Studio's in-memory images: what `assets.keepImage` stores in the page.
 *
 * The image library (`cascade.image.*`) hands every intermediate on as pixels
 * (doc/PROJECT_AUTHORING.md, "How an image travels between nodes"). Under
 * `cascade run` the host keeps them and writes a PNG behind; Studio keeps them
 * here and writes nothing, which is what the class nodes did — they passed
 * float buffers in memory, never a file. Without this, each cook of each image
 * node would encode a PNG, upload it into the project's `assets/images/` and
 * fetch it back for the next node and the Viewer.
 *
 * A kept image has a path under `.cascade-studio/` that names no file. The
 * page reads it back three ways: `imagePixels` (the next image node), `read`
 * (a project node reading bytes: encoded to PNG on demand), and `url` (the
 * Viewer and port previews, through `mediaUrl`: a data URL drawn once per
 * image). A server-side reader cannot see it — a Python stage given a kept
 * path finds no file — which is no worse than before, when the same port held
 * an `ImageBuffer` object no server could read either.
 *
 * A GPU node's picture stays a texture (`KeptSurface`, studioTextures.ts): the
 * Viewer draws it on a canvas and its pixels are read back once, when asked.
 *
 * Bounded: each node keeps its last few images (a re-cook supersedes the one
 * before, but a downstream node may still be reading it) and the store drops
 * the oldest past a byte budget.
 */
import type { ImagePixels } from '../../../packages/contracts/src/index.js';

const STUDIO_IMAGE_ROOT = '.cascade-studio/';
const PER_NAME = 3;
const BUDGET_BYTES = 512 * 1024 * 1024;

/** A picture held on the GPU. `read` and `url` may be asked once each; the store remembers both. */
export interface KeptSurface {
  readonly width: number;
  readonly height: number;
  read(): Promise<ImagePixels>;
  url(): string;
  present(canvas: HTMLCanvasElement): void;
  release(): void;
}

/** Pixels from the image library, a texture, or a written file's bytes (a page with no server: frozenStudio.ts). */
interface Kept {
  pixels?: ImagePixels;
  reading?: Promise<ImagePixels>;
  readonly surface?: KeptSurface;
  readonly file?: Uint8Array;
  readonly name: string;
  url?: string;
}

const kept = new Map<string, Kept>();
let bytes = 0;
let sequence = 0;

function clean(path: string): string {
  return path.replace(/^\.\//, '');
}

const size = ({ pixels, file, surface }: Kept) =>
  (pixels?.data.byteLength ?? 0) + (file?.byteLength ?? 0) + (surface ? surface.width * surface.height * 4 : 0);

/** Pictures on show from an earlier pass of a loop, which later passes must not push out. */
const pinned = new Map<string, number>();

/** Keeps a picture until the returned call. Undefined for any other value. */
export function pinStudioImage(value: unknown): (() => void) | undefined {
  const path = (value as { path?: unknown } | null | undefined)?.path;
  const name = typeof path === 'string' ? clean(path) : '';
  if (!kept.has(name)) return undefined;
  pinned.set(name, (pinned.get(name) ?? 0) + 1);
  return () => {
    const left = (pinned.get(name) ?? 1) - 1;
    if (left) pinned.set(name, left);
    else pinned.delete(name);
  };
}

function drop(path: string): void {
  const entry = kept.get(path);
  if (!entry || pinned.has(path)) return;
  kept.delete(path);
  bytes -= size(entry);
  if (entry.file && entry.url) URL.revokeObjectURL(entry.url);
  entry.surface?.release();
}

/** Keep pixels under a fresh path. `name` groups a node's successive images. */
export function keepStudioImage(pixels: ImagePixels, name = 'image.png'): string {
  return keep({ pixels, name });
}

/** Keep a texture under a fresh path; the store releases it when it drops the path. */
export function keepStudioSurface(surface: KeptSurface, name = 'image.png'): string {
  return keep({ surface, name });
}

/** Keep a written file's bytes under a fresh path, shown through a blob URL. */
export function keepStudioFile(file: Uint8Array, name = 'asset.bin', mediaType = ''): string {
  return keep({ file, name, url: URL.createObjectURL(new Blob([file as BlobPart], { type: mediaType })) });
}

function keep(entry: Kept): string {
  const safe = entry.name.replace(/[^A-Za-z0-9._-]/g, '_') || 'image.png';
  const path = `${STUDIO_IMAGE_ROOT}${++sequence}-${safe}`;
  kept.set(path, { ...entry, name: safe });
  bytes += size(entry);
  const siblings = [...kept].filter(([, entry]) => entry.name === safe).map(([key]) => key);
  for (const old of siblings.slice(0, Math.max(0, siblings.length - PER_NAME))) drop(old);
  for (const old of kept.keys()) {
    if (bytes <= BUDGET_BYTES || old === path) break;
    drop(old);
  }
  return path;
}

/** Whether a path names an in-page image, kept still or not: its path names its exact bytes, for good. */
export function isStudioPath(path: string): boolean {
  return clean(path).startsWith(STUDIO_IMAGE_ROOT);
}

export function isStudioImage(path: string): boolean {
  return kept.has(clean(path));
}

export function studioImagePixels(path: string): ImagePixels | undefined {
  return kept.get(clean(path))?.pixels;
}

/** A kept image's pixels, read back from the GPU the first time when that is where they are. */
export async function loadStudioPixels(path: string): Promise<ImagePixels | undefined> {
  const entry = kept.get(clean(path));
  return entry && pixelsOf(entry);
}

async function pixelsOf(entry: Kept): Promise<ImagePixels | undefined> {
  if (entry.pixels || !entry.surface) return entry.pixels;
  entry.reading ??= entry.surface.read().then((pixels) => {
    if ([...kept.values()].includes(entry)) bytes += pixels.data.byteLength;
    return (entry.pixels = pixels);
  });
  return entry.reading.catch((error) => {
    entry.reading = undefined;
    throw error;
  });
}

/** Whether the Viewer can draw this path on a canvas (`presentStudioImage`). */
export function isStudioSurface(path: string): boolean {
  return !!kept.get(clean(path))?.surface;
}

/** Draw a texture the store holds; its size, or null when the path holds none. */
export function presentStudioImage(path: string, canvas: HTMLCanvasElement): { width: number; height: number } | null {
  const surface = kept.get(clean(path))?.surface;
  if (!surface) return null;
  surface.present(canvas);
  return { width: surface.width, height: surface.height };
}

interface CanvasLike {
  width: number;
  height: number;
  getContext(kind: '2d'): { putImageData(data: unknown, x: number, y: number): void } | null;
}

function draw(pixels: ImagePixels): CanvasLike {
  const globals = globalThis as {
    document?: { createElement(tag: 'canvas'): CanvasLike };
    OffscreenCanvas?: new (width: number, height: number) => CanvasLike;
    ImageData?: new (data: Uint8ClampedArray, width: number, height: number) => unknown;
  };
  if (!globals.ImageData) throw new Error('Studio cannot draw a kept image: no ImageData here');
  let canvas: CanvasLike;
  if (globals.document) {
    canvas = globals.document.createElement('canvas');
    canvas.width = pixels.width;
    canvas.height = pixels.height;
  } else if (globals.OffscreenCanvas) {
    canvas = new globals.OffscreenCanvas(pixels.width, pixels.height);
  } else {
    throw new Error('Studio cannot draw a kept image: no canvas here');
  }
  canvas.getContext('2d')!.putImageData(new globals.ImageData(pixels.data, pixels.width, pixels.height), 0, 0);
  return canvas;
}

/** A kept image as PNG bytes, for a reader that wants a file's contents. */
export async function studioImageBytes(path: string): Promise<Uint8Array | undefined> {
  const entry = kept.get(clean(path));
  if (!entry) return undefined;
  if (entry.file) return entry.file;
  const canvas = draw((await pixelsOf(entry))!) as CanvasLike & {
    toBlob?(callback: (blob: Blob | null) => void, type?: string): void;
    convertToBlob?(options: { type: string }): Promise<Blob>;
  };
  const blob = canvas.convertToBlob
    ? await canvas.convertToBlob({ type: 'image/png' })
    : await new Promise<Blob | null>((resolve) => canvas.toBlob!(resolve, 'image/png'));
  if (!blob) throw new Error(`Studio could not encode ${path}`);
  return new Uint8Array(await blob.arrayBuffer());
}

/** A kept image as a URL an <img> can show, drawn once; undefined for any other path. */
export function studioImageUrl(path: string): string | undefined {
  const entry = kept.get(clean(path));
  if (!entry) return undefined;
  entry.url ??= entry.surface && !entry.pixels ? entry.surface.url() : (draw(entry.pixels!) as CanvasLike & { toDataURL(type?: string): string }).toDataURL('image/png');
  return entry.url;
}
