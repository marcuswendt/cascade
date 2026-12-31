import type { Geometry, NodeExecutionContext } from "@cascade/contracts";
import { asScene, MAX_LIGHTS } from "@cascade/contracts";

import {
  renderScene,
  renderToPng,
  type DrawingSurface,
} from "../../geometry/render.js";
import type { renderDefinition } from "./definitions.js";

/**
 * `cascade.geo.Render` — the 3D-to-2D half of `PLAN viewport.md`.
 *
 * Beside `SvgExport` rather than in a namespace of its own, and the naming
 * argument is in the plan: `cascade.geo.Render` puts it next to the node it
 * shares a style vocabulary with, while `cascade.render.Scene` would start a
 * namespace holding one node — a promise rather than a structure.
 *
 * **It is a node and not a viewport button** because a render is part of the
 * document: it has a resolution, it is what a series renders per instance, and
 * `cascade run --frames` has to produce it without a browser. A button produces
 * a file; a node produces a value other nodes consume, and the second is the
 * whole point of the graph.
 *
 * `portable`, needing only `assets`: both hosts supply `OffscreenCanvas`, and
 * software draws everything, so it runs in every host including CI. Where the
 * host has a graphics card (`optionalCapabilities`), shaded scenes are drawn on
 * it instead, with slightly different edges. The runtime's cache keys say which.
 * Bump the definition's `version` with every change to the picture, the card's
 * included: its drawing code is loaded on demand and so is in no key.
 */
/**
 * The one host assumption, and it lives here rather than in the renderer.
 *
 * Both hosts supply `OffscreenCanvas` — the browser natively, the headless host
 * through @napi-rs/canvas — so a `portable` node can draw. `packages/runtime`
 * itself compiles without a DOM lib and must not reach for a global, which is
 * why the renderer takes a factory and this is where it comes from.
 */
function hostSurface(width: number, height: number): DrawingSurface {
  const factory = (globalThis as { OffscreenCanvas?: new (w: number, h: number) => DrawingSurface })
    .OffscreenCanvas;
  if (!factory) {
    throw new Error(
      "cascade.geo.Render needs OffscreenCanvas, which this host does not provide",
    );
  }
  return new factory(width, height);
}

/** Constant, so that an animation says it once. Materials are only seen under lights, on a card too. */
const NOT_LIT =
  "The scene's lights, and any materials (rough, metallic, Ce), were not drawn. They show only on solid faces drawn on a graphics card: " +
  "render on a machine with a working one, and check that the scene has solid faces.";
const NO_LIGHTS =
  "The scene's materials (rough, metallic, Ce) were not drawn, because the scene has no lights. " +
  "Add a light to the scene; it shows on solid faces drawn on a graphics card.";

/** Whether anything drawn has a material, the shapes that packed copies stand for included. */
async function hasMaterials(geometry: readonly Geometry[]): Promise<boolean> {
  const { materialsOf } = await import("../../geometry/gpu/materials.js");
  const has = (one: Geometry): boolean =>
    one.primitiveCount > 0 && (materialsOf(one) !== 0 || !!one.packed?.shapes.some(has));
  return geometry.some(has);
}

let warnedUnlit = false;

/** Said once: an animation would say it at every frame. */
function warnUnlit(): void {
  if (warnedUnlit) return;
  warnedUnlit = true;
  warn("cascade.geo.Render ignored the scene's lights and materials: only solid faces drawn on a graphics card are lit.");
}

/** For `parity`, whose headless cooks have said it before its Studio cook. */
export function unlitSaid(): void {
  warnedUnlit = true;
}

function warn(message: string): void {
  (globalThis as { console?: { warn(message: string): void } }).console?.warn(message);
}

/** Studio's loops and the web player do not show notices yet, so the console still says it there. */
export const executeRenderInBrowser = (context: NodeExecutionContext<typeof renderDefinition>): Promise<void> =>
  executeRender(context, true);

export async function executeRender(
  context: NodeExecutionContext<typeof renderDefinition>,
  toConsole = !context.warn,
): Promise<void> {
  const { props } = context;
  const scene = asScene(context.inputs.scene);
  /**
   * The camera input wins over the scene's own, so one scene can be rendered
   * from several viewpoints without being rebuilt.
   *
   * And a render still refuses to invent one. The viewport may fall back to
   * whatever camera you have navigated to, because a view is a way of looking;
   * a render is a document, and a document with an implicit camera is one
   * nobody can reproduce — including `cascade run --frames`, which has no
   * viewport to borrow from.
   */
  const camera = context.inputs.camera ?? scene.camera;
  if (!camera) {
    throw new Error(
      "cascade.geo.Render has no camera — wire a cascade.core.Camera to its camera input, or into the scene",
    );
  }

  if (scene.lights.length > MAX_LIGHTS) {
    throw new Error(`cascade.geo.Render takes at most ${MAX_LIGHTS} lights; this scene has ${scene.lights.length}.`);
  }

  // Drawn with no background, which then goes in behind the shadow.
  const ground = props.groundShadow > 0 ? await import("../../geometry/groundShadow.js") : undefined;
  const shadow = ground?.groundShadow(scene, camera, props.groundShadowSoftness);
  const options = {
    camera,
    size: [props.size[0], props.size[1]] as [number, number],
    ...(props.background[3] > 0 && !shadow ? { background: props.background } : {}),
    stroke: props.stroke,
    strokeWidth: props.strokeWidth,
    opacity: props.opacity,
    pointRadius: props.pointRadius,
    drawPoints: props.drawPoints,
    surface: hostSurface,
  };
  let surface: DrawingSurface | undefined;
  const { gpu } = context.capabilities;
  if (gpu) {
    try {
      // Loaded here, so that a host with no card never loads it.
      const { drawOnCard } = await import("../../geometry/gpu/index.js");
      surface = await drawOnCard(gpu, scene.geometry, { ...options, fill: props.fill, lights: scene.lights });
    } catch (error) {
      // Software's picture from a host with a card: it must not be kept under the card's key.
      context.doNotCache?.();
      warn(`cascade.geo.Render drew in software: ${error instanceof Error ? error.message : error}`);
    }
  }
  const lights = scene.lights.length > 0;
  if (lights && !surface) context.warn?.(NOT_LIT);
  if (!lights && context.warn && (await hasMaterials(scene.geometry))) context.warn(NO_LIGHTS);
  if (!surface) {
    if (lights && toConsole) warnUnlit();
    // Loaded here so that the rasteriser stays out of Studio's first paint.
    const { packedLayer, solidShader } = await import("../../geometry/shade.js");
    surface = renderScene(scene.geometry, { ...options, shade: solidShader(props.fill), copies: packedLayer });
  }

  if (ground && shadow)
    ground.layShadow(surface, camera, shadow, { amount: props.groundShadow * props.opacity, background: props.background });

  const bytes = await renderToPng(surface);
  const asset = await context.capabilities.assets.write(
    bytes,
    { mediaType: "image/png", suggestedName: props.filename },
    { signal: context.signal },
  );
  context.outputs.asset.set(asset);
  context.outputs.image.set({
    path: asset.path ?? props.filename,
    size: [surface.width, surface.height],
    channels: "rgba",
    depth: "u8",
    space: "srgb",
  });
}
