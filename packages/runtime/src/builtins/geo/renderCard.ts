import type { GpuCapability } from "@cascade/contracts";

import type { DrawingSurface } from "../../geometry/render.js";
import type { ImageOptions, ImageRenderer } from "../../geometry/gpu/index.js";
import type { Geometry } from "@cascade/contracts";

interface Slot {
  made?: Promise<ImageRenderer>;
}

/**
 * The scene drawn on the graphics card, or `undefined` when nothing in it is
 * shaded. Rejects when the card cannot: the caller draws in software.
 *
 * The drawing code is loaded here, so a host with no card never loads it. The
 * pipelines are kept in the node's gpu cache; a renderer that failed to be made
 * is dropped, so the next cook tries again.
 */
export async function drawOnCard(
  gpu: GpuCapability,
  geometry: readonly Geometry[],
  options: ImageOptions,
): Promise<DrawingSurface | undefined> {
  const { createImageRenderer, hasShadedFaces } = await import("../../geometry/gpu/index.js");
  if (!geometry.some(hasShadedFaces)) return undefined;
  const slot = gpu.cache<Slot>(
    "image-renderer",
    () => ({}),
    (held) => void held.made?.then((renderer) => renderer.destroy(), () => {}),
  );
  slot.made ??= createImageRenderer(gpu.device).catch((error: unknown) => {
    slot.made = undefined;
    throw error;
  });
  return (await slot.made).draw(geometry, options);
}
