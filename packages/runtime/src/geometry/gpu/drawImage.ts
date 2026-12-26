/**
 * A scene drawn on the graphics card and brought back as the surface
 * `renderScene` would have returned, for Render to write out.
 *
 * A picture comes back whole or the promise is rejected: too large for the card,
 * refused by it, or the device lost. The caller then draws it in software. An
 * error in the scene itself is thrown here too, and software reports it again.
 */
import type { Color, Geometry, Light } from '@cascade/contracts';
import { startSurface, type DrawingSurface, type RenderOptions } from '../render.js';
import { isSolid, packCopies, packShape, type CopyPack, type ShapePack } from './packCopies.js';
import { packFaces, type FacePack } from './packFaces.js';
import { packLines, type LinePack, type LineStyle } from './packLines.js';
import { createViewRenderer, type ViewLayer, type ViewRenderer } from './viewRenderer.js';

/** Render's options. Faces are always shaded and copies always drawn whole. */
export interface ImageOptions extends Omit<RenderOptions, 'shade' | 'copies'> {
  /** Colour of shaded faces with no `Cd`, as `solidShader` takes it. */
  readonly fill?: Color;
  /** The scene's lights. With none, shaded faces are lit from the camera. */
  readonly lights?: readonly Light[];
}

/** Holds only its pipelines between pictures. */
export interface ImageRenderer {
  draw(geometry: readonly Geometry[], options: ImageOptions): Promise<DrawingSurface>;
  destroy(): void;
}

/** One geometry ready to upload. */
interface Packed {
  readonly faces?: FacePack;
  readonly lines?: LinePack;
  readonly copies?: { readonly pack: CopyPack; readonly shapes: readonly ShapePack[] };
}

// As in scene.ts: numbers, because Dawn has no such globals.
const MAP_READ = 1;
const COPY_DST = 8;
const COPY_SRC = 1;
const RENDER_ATTACHMENT = 16;
const FORMAT = 'rgba8unorm';

/** A scene may take this much of the card. Past it software draws, before the card runs out. */
const MOST_BYTES = 2 * 2 ** 30;

export async function createImageRenderer(device: GPUDevice): Promise<ImageRenderer> {
  const renderer = await scoped(device, () => createViewRenderer(device, FORMAT));
  return {
    async draw(geometry, options) {
      const [width, height] = options.size.map((side) => Math.max(1, Math.round(side))) as [number, number];
      const stride = Math.ceil((width * 4) / 256) * 256;
      const { maxTextureDimension2D: side, maxBufferSize, maxStorageBufferBindingSize } = device.limits;
      if (Math.max(width, height) > side) throw new Error(`A picture of ${width} by ${height} is over this graphics card's limit of ${side} pixels a side.`);
      if (stride * height > maxBufferSize) throw new Error(`A picture of ${width} by ${height} is more than this graphics card can hand back.`);

      // A canvas ignores a width of 0 and keeps the 1 it starts with.
      const style: LineStyle = { ...options, strokeWidth: options.strokeWidth > 0 ? options.strokeWidth : 1 };
      const packed = geometry.map((one) => pack(one, style, options.fill, !!options.lights?.length));
      refuseTooLarge(packed, Math.min(maxBufferSize, maxStorageBufferBindingSize));

      const held: { destroy(): void }[] = [];
      try {
        const read = await scoped(device, () => {
          const target = device.createTexture({ size: [width, height], format: FORMAT, usage: RENDER_ATTACHMENT | COPY_SRC });
          held.push(target);
          const buffer = device.createBuffer({ size: stride * height, usage: MAP_READ | COPY_DST });
          held.push(buffer);
          renderer.draw(options.camera, packed.map((one) => upload(renderer, one, held)), target, options.opacity, options.lights);
          const encoder = device.createCommandEncoder();
          encoder.copyTextureToBuffer({ texture: target }, { buffer, bytesPerRow: stride }, [width, height]);
          device.queue.submit([encoder.finish()]);
          return buffer;
        });
        await read.mapAsync(MAP_READ).catch(lost);
        return laidOver(new Uint8Array(read.getMappedRange()), stride, options);
      } finally {
        renderer.release();
        // Copies before the shapes they are of.
        held.reverse().forEach((one) => one.destroy());
      }
    },
    destroy: () => renderer.destroy(),
  };
}

/** A lost device rejects what is asked of it, and may not say why. */
function lost(cause: unknown): never {
  throw Object.assign(new Error('The graphics card stopped before the picture was done.'), { cause });
}

/**
 * Runs `work` and rejects with what the card has to say about it. The scopes
 * close before anything is awaited, so that they never hold another's errors.
 */
async function scoped<T>(device: GPUDevice, work: () => T): Promise<Awaited<T>> {
  device.pushErrorScope('out-of-memory');
  device.pushErrorScope('validation');
  let result: T;
  let errors: Promise<(GPUError | null)[]>;
  try {
    result = work();
  } finally {
    errors = Promise.all([device.popErrorScope(), device.popErrorScope()]).catch(lost);
    // Heard below, unless `work` threw.
    errors.catch(() => {});
  }
  const [done, found] = await Promise.all([result, errors]);
  const error = found.find((one) => one);
  if (error) throw new Error(`The graphics card could not draw this: ${error.message}`);
  return done;
}

function pack(geometry: Geometry, style: LineStyle, fill: Color | undefined, lit: boolean): Packed {
  if (!geometry.packed) return { faces: packFaces(geometry, fill, lit), lines: packLines(geometry, style) };
  const shapes = geometry.packed.shapes.map((shape) => packShape(shape, isSolid(geometry), style, fill, lit));
  const copies = packCopies(geometry, shapes.map(({ facts }) => facts), style, lit);
  return { ...(copies.rest && pack(copies.rest, style, fill, lit)), copies: { pack: copies, shapes } };
}

function refuseTooLarge(packed: readonly Packed[], limit: number): void {
  let total = 0;
  for (const { faces, lines, copies } of packed) {
    for (const part of [faces, lines, copies?.pack, ...(copies?.shapes ?? []).flatMap((shape) => [shape.faces, shape.lines])])
      for (const array of Object.values(part ?? {})) {
        if (!ArrayBuffer.isView(array)) continue;
        if (array.byteLength > limit) throw new Error('A geometry of this scene is larger than this graphics card can hold in one piece.');
        total += array.byteLength;
      }
    // The card counts the segments of all copies of a shape in 32 bits.
    if (copies?.pack.groups.some(({ shape, count }) => copies.shapes[shape]!.facts.segments * count >= 2 ** 32))
      throw new Error('The copies of this scene have more lines than a graphics card can count.');
  }
  if (total > MOST_BYTES) throw new Error('This scene is larger than is put on a graphics card.');
}

/** Everything made is added to `held`, what is used before what uses it. */
function upload(renderer: ViewRenderer, { faces, lines, copies }: Packed, held: { destroy(): void }[]): ViewLayer {
  const keep = <T extends { destroy(): void }>(one: T): T => {
    held.push(one);
    return one;
  };
  const meshes = (from: { faces?: FacePack; lines?: LinePack }) => ({
    faces: from.faces && keep(renderer.uploadFaces(from.faces)),
    lines: from.lines && keep(renderer.uploadLines(from.lines)),
  });
  return { ...meshes({ faces, lines }), copies: copies && keep(renderer.uploadCopies(copies.pack, copies.shapes.map(meshes))) };
}

/** The card's picture, premultiplied and over nothing, laid over the background on a surface of the host's. */
function laidOver(card: Uint8Array, stride: number, options: ImageOptions): DrawingSurface {
  const { canvas, context } = startSurface(options);
  const { width, height } = canvas;
  const image = context.getImageData(0, 0, width, height);
  const { data } = image;
  for (let y = 0; y < height; y += 1) {
    let from = y * stride;
    let at = y * width * 4;
    for (let x = 0; x < width; x += 1, from += 4, at += 4) {
      const alpha = card[from + 3]!;
      if (alpha === 0) continue;
      // Both shares of 255, as a canvas keeps colour without its alpha multiplied in.
      const under = (data[at + 3]! * (255 - alpha)) / 255;
      const out = alpha + under;
      for (let c = 0; c < 3; c += 1) data[at + c] = (card[from + c]! * 255 + data[at + c]! * under) / out;
      data[at + 3] = out;
    }
  }
  context.putImageData(image, 0, 0);
  return canvas;
}
