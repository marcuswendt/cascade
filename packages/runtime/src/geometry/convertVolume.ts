import { createVolume, type Geometry, type Volume, type VolumeClass } from "@cascade/contracts";

import { geometryError } from "./attributes.js";
import { closeGrid, densityAt, openGrid, placeGrid, redistance, surfaceSlope, type DistanceGrid } from "./distanceGrid.js";
import { chooseVolumes, keepSurface, replaceVolumes } from "./reshapeVolume.js";

export interface ConvertVolumeOptions {
  readonly to?: VolumeClass;
  /** To density: how wide the fall from 1 to 0 is, in world units, half on each side of the surface. 0 is two voxels. */
  readonly falloff?: number;
  /** To distance: the surface is where the density passes this. */
  readonly threshold?: number;
  /** Only volumes of this name. Empty means every volume. */
  readonly name?: string;
}

/**
 * Volumes as density or as distance, after the class conversion of Houdini's
 * Convert VDB. A volume of the wanted class already is shared, not copied, and
 * so is everything that is not a volume.
 */
export function convertVolume(geometry: Geometry, { to = "density", falloff = 0, threshold = 0.5, name = "" }: ConvertVolumeOptions = {}): Geometry {
  if (!(falloff >= 0) || !Number.isFinite(falloff))
    geometryError("falloff", "the falloff must be a finite number of 0 or more");
  if (!(threshold > 0) || !Number.isFinite(threshold))
    geometryError("threshold", "the threshold must be a finite number above 0, because empty space has a density of 0");
  return replaceVolumes(geometry, chooseVolumes(geometry, name), (volume) => {
    if (volume.class === to) return volume;
    return to === "density" ? toDensity(volume, falloff / volume.voxelSize || 2) : toDistance(volume, threshold);
  });
}

/** `falloff` in voxels. The grid grows where the fall would be cut off at its edge. */
function toDensity(volume: Volume, falloff: number): Volume {
  const grid = openGrid(volume, Math.ceil(falloff / 2) + 1);
  // With nothing inside there may still be a fall, from a surface just past the edge.
  const { data, size, start } = grid ?? { data: volume.data.map((value) => value / volume.voxelSize), size: volume.size, start: [0, 0, 0] as const };
  if (grid && data.length > volume.data.length) redistance(grid, 1);
  for (let index = 0; index < data.length; index += 1) data[index] = densityAt(data[index]!, falloff);
  return placeGrid({ ...volume, class: "density" }, { data, size, start });
}

function toDistance(volume: Volume, threshold: number): Volume {
  const { size } = volume;
  const data = volume.data.map((density) => threshold - density);
  // Roughly in voxels, so that a solid cut by the grid's edge is closed half a voxel past it.
  const slope = surfaceSlope(size, data) ?? 1;
  for (let index = 0; index < data.length; index += 1) data[index]! /= slope;
  const grid = openGrid({ ...volume, class: "distance", voxelSize: 1, data }, 3);
  // Nothing is as dense as the threshold: one sample outside, as VolumeCombine leaves.
  if (!grid) return createVolume({ ...volume, class: "distance", size: [1, 1, 1], data: Float32Array.of(volume.voxelSize) });
  let least = Infinity, most = -Infinity;
  for (const value of data) {
    if (value < least) least = value;
    if (value > most) most = value;
  }
  const { soft, right } = besideClamped(grid, least, most);
  redistance(grid);
  keepSurface(grid, soft, right, false);
  return closeGrid({ ...volume, class: "distance" }, grid);
}

/**
 * Distances next to samples that have run into the least or the greatest
 * density. A fall two voxels wide is mostly such samples, and a slope measured
 * across them is too flat. On each axis the steeper of the two differences is
 * the one towards the surface, where a fall is not cut off yet.
 */
function besideClamped({ size: [a, b, c], data }: DistanceGrid, least: number, most: number): { soft: Float32Array; right: Uint8Array } {
  const soft = new Float32Array(data.length);
  const right = new Uint8Array(data.length);
  const clamped = (value: number): boolean => value <= least || value >= most;
  for (let z = 1; z < c - 1; z += 1)
    for (let y = 1; y < b - 1; y += 1)
      for (let x = 1; x < a - 1; x += 1) {
        const at = x + a * (y + b * z), own = data[at]!;
        if (clamped(own)) continue;
        let square = 0, beside = false;
        for (let axis = 0, step = 1; axis < 3; step *= axis === 0 ? a : b, axis += 1) {
          const ahead = data[at + step]!, behind = data[at - step]!;
          beside ||= clamped(ahead) || clamped(behind);
          square += Math.max(Math.abs(ahead - own), Math.abs(own - behind)) ** 2;
        }
        if (!beside || square === 0) continue;
        soft[at] = own / Math.sqrt(square);
        right[at] = 1;
      }
  return { soft, right };
}
