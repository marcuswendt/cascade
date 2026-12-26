import type { Geometry, GpuCapability } from '@cascade/contracts';
import type { DrawingSurface } from '../render.js';
import { createImageRenderer, type ImageOptions, type ImageRenderer } from './drawImage.js';
import { hasShadedFaces } from '../shade.js';

interface Slot {
  made?: Promise<ImageRenderer>;
}

/**
 * The scene drawn on the graphics card, or `undefined` when nothing in it is
 * shaded. Rejects when the card cannot: the caller draws in software.
 *
 * The pipelines are kept in the gpu cache it is given; a renderer that failed to
 * be made is dropped, so the next picture tries again.
 */
export async function drawOnCard(
  gpu: GpuCapability,
  geometry: readonly Geometry[],
  options: ImageOptions,
): Promise<DrawingSurface | undefined> {
  if (!geometry.some(hasShadedFaces)) return undefined;
  const slot = gpu.cache<Slot>(
    'image-renderer',
    () => ({}),
    (held) => void held.made?.then((renderer) => renderer.destroy(), () => {}),
  );
  slot.made ??= createImageRenderer(gpu.device).catch((error: unknown) => {
    slot.made = undefined;
    throw error;
  });
  return (await slot.made).draw(geometry, options);
}
