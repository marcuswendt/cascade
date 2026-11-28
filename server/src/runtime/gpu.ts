/**
 * `cascade/gpu` — WebGPU's flag namespaces as plain values.
 *
 * Small, and it was load-bearing. TypeScript's DOM library declares the WebGPU
 * *interfaces* but not the constant objects, so the only way to reach
 * `GPUTextureUsage.RENDER_ATTACHMENT` was off `globalThis` — which
 * `architecture/ambient-state` correctly forbids inside a node module, because
 * an ambient read makes a node's inputs invisible to the static reader that
 * lets `cascade check` say anything without cooking.
 *
 * So a sketch had to choose between a rule and a working shader, and it chose
 * a project library file to hide the read in. Both stay honest now: the rule
 * keeps its teeth and a node imports these instead. That is the whole reason
 * this file exists, and it is why it had to land with the capability rather
 * than after it — a rule whose only workaround is removed at the same moment
 * is a rule; one enforced a release earlier is a nuisance.
 *
 * The values are fixed by the WebGPU specification, not by an implementation,
 * which is what makes writing them down safe rather than a guess. They are
 * checked against a real browser's own globals in `tests/gpu-usage-flags.test.ts`
 * — the numbers below were verified against Chrome rather than recalled.
 */

import { createCanvas, writeImage, type ImageAssets, type ImageRef } from './image.js';

/** `GPUBufferUsage`. */
export const BufferUsage = {
  MAP_READ: 0x0001,
  MAP_WRITE: 0x0002,
  COPY_SRC: 0x0004,
  COPY_DST: 0x0008,
  INDEX: 0x0010,
  VERTEX: 0x0020,
  UNIFORM: 0x0040,
  STORAGE: 0x0080,
  INDIRECT: 0x0100,
  QUERY_RESOLVE: 0x0200,
} as const;

/** `GPUTextureUsage`. */
export const TextureUsage = {
  COPY_SRC: 0x01,
  COPY_DST: 0x02,
  TEXTURE_BINDING: 0x04,
  STORAGE_BINDING: 0x08,
  RENDER_ATTACHMENT: 0x10,
  /**
   * Chrome 147 has this and it is newer than the rest — verified present
   * 2026-09-08 alongside the others, but do not assume every implementation
   * carries it. Included rather than omitted deliberately: leaving it out
   * would send a node that wants it back to `globalThis`, which is the exact
   * ambient read this file exists to remove, so an honest constant with a
   * caveat beats an omission that forces a rule violation.
   */
  TRANSIENT_ATTACHMENT: 0x20,
} as const;

/** `GPUShaderStage`, for a bind group layout entry's `visibility`. */
export const ShaderStage = {
  VERTEX: 0x1,
  FRAGMENT: 0x2,
  COMPUTE: 0x4,
} as const;

/** `GPUMapMode`, for `buffer.mapAsync`. */
export const MapMode = {
  READ: 0x1,
  WRITE: 0x2,
} as const;

/** `GPUColorWrite`, for a colour target's `writeMask`. */
export const ColorWrite = {
  RED: 0x1,
  GREEN: 0x2,
  BLUE: 0x4,
  ALPHA: 0x8,
  ALL: 0xf,
} as const;

/**
 * Let the event loop turn once before a copy that ends in `mapAsync`.
 *
 * Dawn's Node binding (`webgpu` 0.6.0 and 0.6.2) segfaults (exit 139) when a
 * readback starts straight after a synchronous stretch that created compute
 * pipelines: the pipeline work finishes on a Dawn thread and the binding hands
 * its completion to the loop, so a `submit` + `mapAsync` that runs before the
 * loop has turned races it. Reproduced 28 Nov 2026 at 256 px: four pipelines,
 * a few ms of plain JavaScript, then a readback crashed 6 runs in 12; with one
 * `setImmediate` before the copy, 0 in 48. Any node that builds a pipeline and
 * then calls `writeTexture` in the same turn hits this, so the helpers yield.
 * Browsers and fake devices lose nothing: one macrotask is microseconds.
 */
export function yieldToGpu(): Promise<void> {
  if (process.env.NOYIELD) return Promise.resolve();
  return new Promise((resolve) => {
    const turn = (globalThis as { setImmediate?: (fn: () => void) => unknown }).setImmediate;
    if (turn) turn(resolve);
    else setTimeout(resolve, 0);
  });
}

/** Read one single-sample rgba8unorm 2D texture into owned, tightly packed
 * top-left RGBA bytes. No colour conversion, PNG encoding or graph transport.
 * The caller owns the source texture and must give it COPY_SRC usage.
 */
export async function readTexture(
  device: GPUDevice,
  texture: GPUTexture,
  options: { signal?: {
    readonly aborted: boolean;
    addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void;
    removeEventListener(type: 'abort', listener: () => void): void;
  } } = {},
): Promise<{ data: Uint8Array<ArrayBuffer>; width: number; height: number }> {
  const { signal } = options;
  if (signal?.aborted) throw new Error('GPU readback aborted');
  if (texture.format !== 'rgba8unorm' || texture.dimension !== '2d'
    || texture.depthOrArrayLayers !== 1 || texture.sampleCount !== 1
    || !(texture.usage & TextureUsage.COPY_SRC)) {
    throw new Error('GPU readback requires a single-sample rgba8unorm 2D texture with COPY_SRC usage');
  }
  const { width, height } = texture;
  const rowBytes = width * 4;
  const bytesPerRow = Math.ceil(rowBytes / 256) * 256;
  await yieldToGpu();
  if (signal?.aborted) throw new Error('GPU readback aborted');
  let buffer: GPUBuffer | undefined;
  let mapped = false;
  let abort: (() => void) | undefined;
  let errorScopeOpen = false;
  try {
    device.pushErrorScope('validation');
    errorScopeOpen = true;
    buffer = device.createBuffer({
      label: 'Cascade RGBA readback', size: bytesPerRow * height,
      usage: BufferUsage.COPY_DST | BufferUsage.MAP_READ,
    });
    const encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, [width, height]);
    device.queue.submit([encoder.finish()]);
    const validation = device.popErrorScope();
    errorScopeOpen = false;
    const completion = Promise.allSettled([buffer.mapAsync(MapMode.READ), validation]);
    let completed: Awaited<typeof completion>;
    if (signal) {
      completed = await Promise.race([completion, new Promise<never>((_, reject) => {
        abort = () => reject(new Error('GPU readback aborted'));
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
      })]);
    } else completed = await completion;
    const mappingResult = completed[0];
    const validationResult = completed[1];
    if (validationResult.status === 'rejected') throw validationResult.reason;
    const validationError = validationResult.value;
    if (validationError) throw new Error(`GPU readback validation failed: ${validationError.message}`);
    if (mappingResult.status === 'rejected') throw mappingResult.reason;
    mapped = true;
    if (signal?.aborted) throw new Error('GPU readback aborted');
    const source = new Uint8Array(buffer.getMappedRange());
    const data = new Uint8Array(rowBytes * height);
    for (let y = 0; y < height; y++) data.set(source.subarray(y * bytesPerRow, y * bytesPerRow + rowBytes), y * rowBytes);
    return { data, width, height };
  } finally {
    if (abort) signal?.removeEventListener('abort', abort);
    if (errorScopeOpen) {
      try { await device.popErrorScope(); }
      catch { /* Preserve the operation's original failure. */ }
    }
    if (mapped) buffer?.unmap();
    buffer?.destroy();
  }
}

/** What `uploadPixels` makes unless told otherwise: readable, sampleable, a compute target. */
export const UPLOAD_USAGE = TextureUsage.COPY_DST | TextureUsage.COPY_SRC | TextureUsage.TEXTURE_BINDING | TextureUsage.STORAGE_BINDING;

/**
 * `readTexture` in reverse: tightly packed top-left RGBA bytes into a new
 * single-sample `rgba8unorm` 2D texture. Rows are padded to 256 bytes in a
 * staging buffer (copyBufferToTexture's rule), the copy is waited for, and the
 * staging buffer is destroyed before this returns. The caller owns the
 * texture. No colour conversion; bytes land as given.
 */
export async function uploadPixels(
  device: GPUDevice,
  pixels: { data: ArrayLike<number> & { readonly buffer?: ArrayBufferLike }; width: number; height: number },
  options: { usage?: number; label?: string; texture?: GPUTexture } = {},
): Promise<GPUTexture> {
  const { width, height } = pixels;
  const rowBytes = width * 4;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
    || pixels.data.length !== rowBytes * height) {
    throw new Error(`GPU upload needs width*height*4 RGBA bytes; got ${pixels.data.length} for ${width}x${height}`);
  }
  const bytesPerRow = Math.ceil(rowBytes / 256) * 256;
  const usage = options.usage ?? UPLOAD_USAGE;
  if (!(usage & TextureUsage.COPY_DST) && !options.texture) throw new Error('GPU upload requires COPY_DST usage');
  await yieldToGpu();
  const source = pixels.data instanceof Uint8Array ? pixels.data
    : ArrayBuffer.isView(pixels.data) ? new Uint8Array(pixels.data.buffer, pixels.data.byteOffset, pixels.data.byteLength)
    : Uint8Array.from(pixels.data);
  let staging: GPUBuffer | undefined;
  let texture: GPUTexture | undefined;
  try {
    texture = options.texture ?? device.createTexture({
      label: options.label ?? 'Cascade RGBA upload', size: [width, height], format: 'rgba8unorm', usage,
    });
    staging = device.createBuffer({
      label: 'Cascade RGBA upload staging', size: bytesPerRow * height,
      usage: BufferUsage.COPY_SRC, mappedAtCreation: true,
    });
    const target = new Uint8Array(staging.getMappedRange());
    if (bytesPerRow === rowBytes) target.set(source);
    else for (let y = 0; y < height; y++) target.set(source.subarray(y * rowBytes, (y + 1) * rowBytes), y * bytesPerRow);
    staging.unmap();
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToTexture({ buffer: staging, bytesPerRow, rowsPerImage: height }, { texture }, [width, height]);
    device.queue.submit([encoder.finish()]);
    await device.queue.onSubmittedWorkDone();
    return texture;
  } catch (error) {
    if (!options.texture) texture?.destroy();
    throw error;
  } finally {
    staging?.destroy();
  }
}

/**
 * The slice of a definition-v1 `NodeExecutionContext` the helpers below use.
 * Loose for the same reason as `cascade/image`'s: a node that forgot to
 * declare `gpu` or `assets` gets a sentence naming it at run time.
 */
export interface GpuNodeContext {
  readonly nodeId?: string;
  readonly capabilities: object;
  readonly signal?: unknown;
}

interface NodeGpu {
  readonly device: GPUDevice;
  cache<T>(key: string, create: (device: GPUDevice) => T, destroy?: (value: T) => void): T;
}

function gpuOf(context: GpuNodeContext): NodeGpu {
  const gpu = (context.capabilities as { gpu?: NodeGpu }).gpu;
  if (!gpu?.device) throw new Error(`${context.nodeId ?? 'node'}: no gpu capability. Declare capabilities: ['gpu'] (headless runs need the optional "webgpu" package; cascade doctor checks it)`);
  return gpu;
}

type ReadbackSignal = NonNullable<Parameters<typeof readTexture>[2]>['signal'];

/** What `renderTarget` makes unless told otherwise: drawable, sampleable, readable. */
export const RENDER_TARGET_USAGE = TextureUsage.RENDER_ATTACHMENT | TextureUsage.TEXTURE_BINDING | TextureUsage.COPY_SRC;

/**
 * `surface()` for the GPU: a node-owned `rgba8unorm` 2D texture of whole
 * pixels, kept between cooks and replaced (the old one destroyed) when the
 * size changes. `key` keeps two targets of one node apart. Pass it to
 * `writeTexture` to publish it as an `image` output.
 */
export function renderTarget(
  context: GpuNodeContext,
  width: number,
  height: number,
  options: { key?: string; usage?: number; label?: string } = {},
): GPUTexture {
  const gpu = gpuOf(context);
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const usage = (options.usage ?? RENDER_TARGET_USAGE) | TextureUsage.COPY_SRC;
  const slot = gpu.cache(`cascade.renderTarget:${options.key ?? 'default'}`, () => ({ texture: null as GPUTexture | null }),
    (held) => held.texture?.destroy());
  const held = slot.texture;
  if (held && held.width === w && held.height === h && held.usage === usage) return held;
  held?.destroy();
  slot.texture = gpu.device.createTexture({
    label: options.label ?? `${context.nodeId ?? 'cascade'} ${options.key ?? 'target'}`,
    size: [w, h], format: 'rgba8unorm', usage,
  });
  return slot.texture;
}

/**
 * `readImage` for the GPU: upload RGBA bytes into a node-owned texture (the
 * `renderTarget` slot for `key`, kept between cooks, replaced on a size
 * change). The mirror of `writeTexture`; it is what lets a node take an input
 * image onto the GPU. Needs `capabilities: ['gpu']`.
 */
export async function uploadTexture(
  context: GpuNodeContext,
  pixels: { data: ArrayLike<number> & { readonly buffer?: ArrayBufferLike }; width: number; height: number },
  options: { key?: string; usage?: number; label?: string } = {},
): Promise<GPUTexture> {
  const gpu = gpuOf(context);
  const target = renderTarget(context, pixels.width, pixels.height, {
    ...options, usage: (options.usage ?? UPLOAD_USAGE) | TextureUsage.COPY_DST,
  });
  return uploadPixels(gpu.device, pixels, { texture: target });
}

/**
 * `writeImage` for the GPU: read an `rgba8unorm` texture back, store it
 * through the `assets` capability and return the `ImageRef` to set on an
 * `image` output. Needs `capabilities: ['gpu', 'assets']`. Bytes are written
 * as they are; `space` only labels them (default `srgb`).
 */
export async function writeTexture(
  context: GpuNodeContext,
  texture: GPUTexture,
  name?: string,
  options: { type?: 'image/png' | 'image/webp' | 'image/jpeg'; quality?: number; space?: 'srgb' | 'linear' } = {},
): Promise<ImageRef> {
  const gpu = gpuOf(context);
  const assets = (context.capabilities as { assets?: ImageAssets }).assets;
  if (!assets) throw new Error(`${context.nodeId ?? 'node'}: writeTexture stores through the assets capability. Declare capabilities: ['gpu', 'assets']`);
  const signal = context.signal as ReadbackSignal | undefined;
  const pixels = await readTexture(gpu.device, texture, signal ? { signal } : {});
  const suggestedName = name ?? `${context.nodeId ?? 'gpu'}.png`;
  const data = new Uint8ClampedArray(pixels.data.buffer, pixels.data.byteOffset, pixels.data.byteLength);
  if ((options.type ?? 'image/png') === 'image/png' && assets.keepImage) {
    const stored = await assets.keepImage({ width: pixels.width, height: pixels.height, data }, { suggestedName }, { signal: context.signal });
    return { path: stored.path, size: [pixels.width, pixels.height], channels: 'rgba', depth: 'u8', space: options.space ?? 'srgb' };
  }
  const canvas = createCanvas(pixels.width, pixels.height);
  const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D | null;
  if (!ctx) throw new Error('cascade/gpu: the canvas has no 2D context to encode the texture');
  ctx.putImageData(new ImageData(data, pixels.width, pixels.height), 0, 0);
  return writeImage(context, canvas, suggestedName, options);
}
