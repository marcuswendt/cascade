import {
  createVolume,
  PRIMITIVE_KINDS,
  type Geometry,
  type Mat3,
  type Mat4,
  type Volume,
  type VolumeAxes,
  type VolumeVector,
} from "@cascade/contracts";

import { geometryError } from "./attributes.js";
import { combine, cross, unit } from "./vectors.js";

const VOLUME_KIND = PRIMITIVE_KINDS.indexOf("volume");

/** The grid a primitive owns, or undefined when it is not a volume. */
export function volumeReader(geometry: Geometry): (primitive: number) => Volume | undefined {
  const { volumes } = geometry;
  if (!volumes) return () => undefined;
  const owned = new Map<number, Volume>();
  geometry.topology.kinds.forEach((kind, primitive) => {
    if (kind === VOLUME_KIND) owned.set(primitive, volumes[owned.size]!);
  });
  return (primitive) => owned.get(primitive);
}

/**
 * The grids of chosen primitives, in the order chosen, for an operation that
 * drops or reorders primitives. The grids are shared, never copied.
 */
export function gatherVolumes(read: (primitive: number) => Volume | undefined, primitives: readonly number[]): readonly Volume[] {
  return primitives.map(read).filter((volume) => volume !== undefined);
}

/** The middle of a volume's box, on one axis. */
export function volumeCentre({ origin, voxelSize, size, axes }: Volume, axis: number): number {
  let centre = origin[axis]!;
  for (let side = 0; side < 3; side += 1) centre += (voxelSize * (size[side]! - 1) * axes[side * 3 + axis]!) / 2;
  return centre;
}

/** The box of a volume's sample centres. */
export function volumeBounds({ origin, voxelSize, size, axes }: Volume): { min: number[]; max: number[] } {
  const min = [...origin];
  const max = [...origin];
  for (let side = 0; side < 3; side += 1)
    for (let axis = 0; axis < 3; axis += 1) {
      const reach = voxelSize * (size[side]! - 1) * axes[side * 3 + axis]!;
      if (reach < 0) min[axis]! += reach;
      else max[axis]! += reach;
    }
  return { min, max };
}

const dot = (a: readonly number[], b: readonly number[]): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;

/**
 * Volumes under a column-major matrix. Voxels are cubes, so only moves,
 * rotations, mirrors and uniform scales are taken. The samples are shared,
 * except that a scaled `distance` needs new ones, being in world units.
 */
export function transformVolumes(volumes: readonly Volume[], matrix: Mat3 | Mat4): readonly Volume[] {
  const m = matrix as readonly number[];
  const flat = m.length === 9;
  const columns = flat
    ? [[m[0]!, m[1]!, 0], [m[3]!, m[4]!, 0], [0, 0, 1]]
    : [m.slice(0, 3), m.slice(4, 7), m.slice(8, 11)];
  const offset = flat ? [m[6]!, m[7]!, 0] : m.slice(12, 15);
  const squared = dot(columns[0]!, columns[0]!);
  if (columns.some((column) => dot(column, column) === 0))
    geometryError("matrix", "a volume cannot be scaled by zero");
  const skewed = columns.some((column, index) =>
    Math.abs(dot(column, column) - squared) > 1e-6 * squared ||
    Math.abs(dot(column, columns[(index + 1) % 3]!)) > 1e-6 * squared);
  if (skewed)
    geometryError("matrix", "a volume cannot take a non-uniform scale or a shear, because its voxels are cubes; scale all three axes by the same amount");
  // Rounding in a rotation must not count as a scale and rewrite the samples.
  const length = Math.sqrt(squared);
  const scale = Math.abs(length - 1) < 1e-9 ? 1 : length;
  return volumes.map((volume) => {
    const moved = combine(columns, volume.origin).map((value, axis) => value + offset[axis]!);
    const [a, b, c] = [0, 3, 6].map((start) => combine(columns, volume.axes.slice(start, start + 3))) as [number[], number[], number[]];
    // Squared up again each time, so that rounding cannot add up over many turns.
    const x = unit(a)!;
    const along = dot(b, x);
    const y = unit(b.map((value, axis) => value - along * x[axis]!))!;
    const normal = cross(x, y);
    const z = dot(normal, c) < 0 ? normal.map((value) => -value) : normal;
    return createVolume({
      ...volume,
      origin: moved as unknown as VolumeVector,
      axes: [...x, ...y, ...z] as unknown as VolumeAxes,
      voxelSize: volume.voxelSize * scale,
      data: volume.class === "distance" && scale !== 1 ? volume.data.map((value) => value * scale) : volume.data,
    });
  });
}
