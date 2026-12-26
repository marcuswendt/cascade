import { createVolume, emptyGeometry, volumeArray, type Geometry, type VolumeClass, type VolumeVector } from "@cascade/contracts";

import { geometryError, numericAttribute, readComponent } from "./attributes.js";
import { densityAt, redistance, resize } from "./distanceGrid.js";
import { positionReader } from "./faces.js";
import type { MeshBounds } from "./meshCheck.js";
import { gridFrame, volumeGeometry, type GridOptions } from "./newGrid.js";
import { BAND, sharpenDepth, splatSpheres } from "./sphereUnion.js";

export interface PointsToVolumeOptions extends GridOptions {
  /** World size of the sphere at each point, times the point's `pscale`. */
  readonly radius?: number;
  /** How far neighbouring spheres reach for each other, in world units. 0 leaves hard creases. */
  readonly blend?: number;
  /** `density` is 1 inside and 0 outside, and passes 0.5 at the surface over two voxels. */
  readonly output?: VolumeClass;
  readonly name?: string;
}

/**
 * Every point as a sphere, all of them one solid, after Houdini's VDB from
 * Particles. What the points belonged to is consumed; detail attributes stay.
 *
 * The blend is a closing: each sphere grows by the blend, the grown spheres are
 * united, and the union shrinks by the same amount, so
 * `distance(x) = blend - depth(x)`, with `depth` the distance from x to the
 * outside of the grown union. It fills every place a ball of that radius cannot
 * get into. It depends on the set of spheres alone, so neither their order nor
 * points on top of each other change it, and it never leaves their convex hull,
 * so the far sides stay put. A smooth minimum, as VolumeCombine has, swells
 * with every point it is given.
 */
export function pointsToVolume(geometry: Geometry, { radius = 0.1, blend = 0, divisions, voxelSize, padding, output = "distance", name = output }: PointsToVolumeOptions = {}): Geometry {
  if (!(radius > 0) || !Number.isFinite(radius)) geometryError("radius", "the radius must be a finite number above 0");
  if (!(blend >= 0) || !Number.isFinite(blend)) geometryError("blend", "the blend must be a finite number of 0 or more");
  let spheres = readSpheres(geometry, radius);
  if (spheres.length === 0) return { ...emptyGeometry(3), detail: geometry.detail };
  const { size, origin, voxel } = gridFrame(sphereBounds(spheres), { divisions, voxelSize, padding });
  refuseSmall(spheres, voxel);
  const reach = blend / voxel;
  // The grown spheres need room that the result does not.
  const room = Math.max(0, Math.ceil(reach) - 1);
  const grown = size.map((count) => count + room * 2) as unknown as VolumeVector;
  const data = volumeArray(grown, voxel).fill(BAND);
  for (let at = 0; at < spheres.length; at += 4) {
    for (let axis = 0; axis < 3; axis += 1) spheres[at + axis] = (spheres[at + axis]! - origin[axis]!) / voxel + room;
    spheres[at + 3] = spheres[at + 3]! / voxel + reach;
  }
  // One order whatever order the points came in, so that ties and rounding fall the same way.
  if (blend > 0) spheres = sortSpheres(spheres);
  const owner = blend > 0 ? new Int32Array(data.length).fill(-1) : undefined;
  splatSpheres(spheres, grown, data, owner);
  // Outside, the nearest sphere gives the true distance. Inside it gives too little where they overlap.
  const near = data.slice();
  redistance({ size: grown, data, start: [0, 0, 0] }, 0, -1);
  if (owner) sharpenDepth(spheres, grown, data, near, owner, reach);
  for (let index = 0; index < data.length; index += 1) {
    const sphere = near[index]!;
    data[index] = (sphere < 0 ? Math.min(sphere, data[index]!) : sphere < BAND ? sphere : data[index]!) + reach;
  }
  const crop = [-room, -room, -room];
  const result = room > 0 ? resize({ size: grown, data, start: [0, 0, 0] }, crop, crop, voxel, 1).data : data;
  for (let index = 0; index < result.length; index += 1)
    result[index] = output === "distance" ? result[index]! * voxel : densityAt(result[index]!, 2);
  return volumeGeometry(createVolume({ name, class: output, size, origin, voxelSize: voxel, data: result }), geometry.detail);
}

/** Four numbers a point: its place and its radius. A point with a pscale of 0 has no size and is left out. */
function readSpheres(geometry: Geometry, radius: number): Float64Array {
  const position = positionReader(geometry);
  const pscale = numericAttribute(geometry.point.pscale, "point.pscale", [1]);
  const spheres = new Float64Array(geometry.pointCount * 4);
  let to = 0;
  for (let point = 0; point < geometry.pointCount; point += 1) {
    const scale = pscale ? readComponent(pscale, point) : 1;
    if (!(scale >= 0) || !Number.isFinite(scale)) geometryError("pscale", `point ${point} has a pscale of ${scale}; it must be a finite number of 0 or more`);
    if (scale === 0) continue;
    for (let axis = 0; axis < 3; axis += 1) spheres[to + axis] = position(point, axis);
    spheres[to + 3] = radius * scale;
    to += 4;
  }
  return spheres.subarray(0, to);
}

/** By place and then by size, without repeats. */
function sortSpheres(spheres: Float64Array): Float64Array {
  const compare = (a: number, b: number): number =>
    spheres[a]! - spheres[b]! || spheres[a + 1]! - spheres[b + 1]! || spheres[a + 2]! - spheres[b + 2]! || spheres[a + 3]! - spheres[b + 3]!;
  const order = Float64Array.from({ length: spheres.length / 4 }, (_, index) => index * 4).sort(compare);
  const sorted = new Float64Array(spheres.length);
  let to = 0;
  order.forEach((at, index) => {
    if (index > 0 && compare(at, order[index - 1]!) === 0) return;
    sorted.set(spheres.subarray(at, at + 4), to);
    to += 4;
  });
  return sorted.subarray(0, to);
}

function sphereBounds(spheres: Float64Array): MeshBounds {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let at = 0; at < spheres.length; at += 4)
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis]!, spheres[at + axis]! - spheres[at + 3]!);
      max[axis] = Math.max(max[axis]!, spheres[at + axis]! + spheres[at + 3]!);
    }
  return { min, max };
}

/** A sphere under a voxel in radius can fall between the samples and vanish. */
function refuseSmall(spheres: Float64Array, voxel: number): void {
  let small = 0, least = Infinity;
  for (let at = 3; at < spheres.length; at += 4) {
    const radius = spheres[at]!;
    if (radius < voxel * (1 - 1e-6)) small += 1;
    least = Math.min(least, radius);
  }
  if (small > 0)
    geometryError("point-radius", `${small} of ${spheres.length / 4} points have a radius under one voxel (${Number(voxel.toPrecision(3))}) and would vanish or break up; the smallest is ${Number(least.toPrecision(3))}. Use a larger radius, more divisions or a voxel size of at most ${Number(least.toPrecision(3))}. A point with a pscale of 0 is left out`);
}
