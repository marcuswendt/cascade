import type { Node } from '@/nodes/Node';
import { setCookOverride } from '@/nodes/cookOverrides';
import { detectCameraRig, isOrbiting, readCamera, type CameraRig, type CameraValues } from './paramCamera';

/**
 * Fill: the Viewer cooks the picture at the panel's shape rather than the
 * node's, so the whole panel shows the scene, and draws the output frame over
 * it as a gate (FillView.svelte).
 *
 * Overscan, not a new framing: the camera is the stored one and the frame
 * inside the cook is exactly what `width` x `height` shows. Wider than the
 * frame needs only more width, because the camera props frame the picture's
 * height (a vertical field of view, a view span over the height). Taller needs
 * the span grown by the same factor: `zoom` divided, else an orbit's `fov`
 * widened. A node with neither only grows sideways.
 *
 * Every value is a cook substitute (cookOverrides): never stored, put back for
 * a save, refused during an export, so renders stay at `width` x `height`.
 */

/** A cook at rest has at most the frame's own pixel density; while moving, this share of it. */
export const MOVING_SCALE = 0.5;
const MAX_SIDE = 8192;
const MIN_SIDE = 16;

export interface FillTarget {
  readonly node: Node;
  readonly width: string;
  readonly height: string;
  readonly rig: CameraRig;
}

const sizeProp = (node: Node, name: string) =>
  node.parameters.find((p) => p.name.toLowerCase() === name && typeof p.value === 'number' && Number.isFinite(p.value) && p.value > 0)?.name;

/** The node Fill can cook wider: numeric `width` and `height` and a camera in its own props. */
export function fillTarget(node: Node | null): FillTarget | null {
  if (!node) return null;
  const width = sizeProp(node, 'width'), height = sizeProp(node, 'height'), rig = detectCameraRig(node.parameters);
  return width && height && rig ? { node, width, height, rig } : null;
}

/** Whether the camera can show more above and below the frame. */
export const canGrowTall = (rig: CameraRig, values: CameraValues): boolean =>
  typeof values.zoom === 'number' || (typeof values.fov === 'number' && isOrbiting(rig, values));

export interface FillCook {
  readonly width: number;
  readonly height: number;
  /** How many frame heights tall the cook is: 1 unless the panel is taller than the frame. */
  readonly grow: number;
}

/**
 * The cook for a panel `panel` device pixels in size showing a `frame`
 * (the node's width and height). The frame keeps the middle of the cook.
 */
export function fillCook(panel: { width: number; height: number }, frame: { width: number; height: number }, moving: boolean, tall: boolean): FillCook {
  const panelAspect = Math.max(1, panel.width) / Math.max(1, panel.height), frameAspect = frame.width / frame.height;
  const aspect = tall ? panelAspect : Math.max(panelAspect, frameAspect);
  const grow = aspect < frameAspect ? frameAspect / aspect : 1;
  // The frame's height on screen, never more pixels than the node renders it at.
  const onScreen = aspect >= panelAspect ? panel.width / aspect / grow : panel.height / grow;
  let height = Math.min(frame.height, onScreen) * grow * (moving ? MOVING_SCALE : 1);
  let width = height * aspect;
  const shrink = Math.min(1, MAX_SIDE / Math.max(width, height));
  width = Math.max(MIN_SIDE, Math.round(width * shrink));
  height = Math.max(MIN_SIDE, Math.round(height * shrink));
  return { width, height, grow };
}

/** The substitutes for one cook: the size, and the camera span when the cook is taller than the frame. */
export function fillOverrides(target: FillTarget, cook: FillCook): Record<string, number> {
  const out: Record<string, number> = { [target.width]: cook.width, [target.height]: cook.height };
  if (cook.grow <= 1 + 1e-6) return out;
  const values = readCamera(target.rig, target.node.parameters);
  if (typeof values.zoom === 'number' && target.rig.roles.zoom) out[target.rig.roles.zoom] = values.zoom / cook.grow;
  else if (typeof values.fov === 'number' && target.rig.roles.fov) {
    out[target.rig.roles.fov] = (2 * Math.atan(Math.tan((values.fov * Math.PI) / 360) * cook.grow) * 180) / Math.PI;
  }
  return out;
}

/** Puts a set of substitutes on a node, clearing the ones it no longer has. True when the next cook changes. */
export function applyOverrides(node: Node, previous: Record<string, number>, next: Record<string, number>): boolean {
  let changed = false;
  for (const name of Object.keys(previous)) if (!(name in next)) changed = setCookOverride(node, name, undefined) || changed;
  for (const [name, value] of Object.entries(next)) changed = setCookOverride(node, name, value) || changed;
  if (changed) node.markDirty();
  return changed;
}

/** The largest centred rectangle of `aspect` in `rect`. */
export function centredFrame<R extends { x: number; y: number; width: number; height: number }>(rect: R, aspect: number) {
  const width = Math.min(rect.width, rect.height * aspect), height = width / aspect;
  return { x: rect.x + (rect.width - width) / 2, y: rect.y + (rect.height - height) / 2, width, height };
}
