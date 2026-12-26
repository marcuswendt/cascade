import type { Geometry } from '@cascade/contracts';
import { surfaceFaces } from '../shade.js';
import { isSolid } from './packCopies.js';

/** Whether software would shade any of it: only such a scene is worth a graphics card. */
export function hasShadedFaces(geometry: Geometry): boolean {
  if ((geometry.point.P?.size ?? 0) > 2 && surfaceFaces(geometry)) return true;
  return !!geometry.packed && isSolid(geometry) && geometry.packed.shapes.some((shape) => surfaceFaces(shape));
}
