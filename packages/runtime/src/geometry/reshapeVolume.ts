import { createGeometry, type Geometry, type Volume, type VolumeVector } from "@cascade/contracts";

import { geometryError } from "./attributes.js";
import { closeGrid, cropGrid, openGrid, redistance, type DistanceGrid } from "./distanceGrid.js";

export type ReshapeOperation = "dilate" | "erode" | "close" | "open" | "shell";
export type ShellSide = "inside" | "centered" | "outside";

export interface ReshapeVolumeOptions {
  readonly operation?: ReshapeOperation;
  /** How far the surface moves, in world units. Shell does not use it. */
  readonly distance?: number;
  /** Shell only: the wall's thickness, in world units. */
  readonly thickness?: number;
  /** Shell only: where the wall lies, seen from the surface. */
  readonly side?: ShellSide;
  /** Only volumes of this name. Empty means every volume. */
  readonly name?: string;
}

export interface SmoothVolumeOptions {
  /** Bumps and dents smaller than about this go, in world units. */
  readonly radius?: number;
  /** Only volumes of this name. Empty means every volume. */
  readonly name?: string;
}

/** Below this many voxels a wall can fall between samples and come out with holes. */
const THINNEST_WALL = 1.5;

/**
 * Distance volumes with their solids grown, shrunk, closed, opened or hollowed
 * out. The grids grow when the solids need room, and the results are true
 * distances again. A solid that vanishes leaves a volume with nothing inside.
 */
export function reshapeVolume(
  geometry: Geometry,
  { operation = "dilate", distance = 0.1, thickness = 0.1, side = "inside", name = "" }: ReshapeVolumeOptions = {},
): Geometry {
  if (operation === "shell") {
    if (!(thickness > 0) || !Number.isFinite(thickness))
      geometryError("thickness", "the wall's thickness must be a finite number above 0");
  } else if (!(distance >= 0) || !Number.isFinite(distance))
    geometryError("distance", "the distance must be a finite number of 0 or more; Grow and Shrink are separate operations");
  return replaceDistances(geometry, name, "VolumeReshape", (volume) => {
    const { voxelSize } = volume;
    if (operation === "shell") {
      if (thickness < THINNEST_WALL * voxelSize * (1 - 1e-6))
        geometryError("thickness", `a wall of ${thickness} is thinner than ${THINNEST_WALL} voxels of "${volume.name}" and would have holes; make it at least ${Number((THINNEST_WALL * voxelSize).toPrecision(3))}, or use smaller voxels`);
      return shell(volume, thickness / voxelSize, side);
    }
    return distance === 0 ? volume : offset(volume, operation, distance / voxelSize);
  });
}

/**
 * Distance volumes with their surfaces smoothed by a Gaussian blur half
 * `radius` wide, so the result does not depend on the voxel size. The blur is
 * applied once more to what it took away, which gives curved shapes nearly all
 * of their size back.
 */
export function smoothVolume(geometry: Geometry, { radius = 0.1, name = "" }: SmoothVolumeOptions = {}): Geometry {
  if (!(radius >= 0) || !Number.isFinite(radius))
    geometryError("radius", "the radius must be a finite number of 0 or more");
  return replaceDistances(geometry, name, "VolumeSmooth", (volume) => {
    if (radius === 0) return volume;
    const width = radius / 2 / volume.voxelSize;
    const grid = openGrid(volume, Math.ceil(3 * width) + 2);
    if (!grid) return volume;
    redistance(grid, 1);
    const { data, size } = grid;
    const sharp = data.slice();
    blur(data, size, width);
    for (let at = 0; at < data.length; at += 1) sharp[at]! -= data[at]!;
    blur(sharp, size, width);
    for (let at = 0; at < data.length; at += 1) data[at]! += sharp[at]!;
    const smooth = cropGrid(grid);
    const soft = smooth.data.slice();
    redistance(smooth);
    keepSurface(smooth, soft);
    return closeGrid(volume, smooth);
  });
}

/** More than reading the surface as flat pieces can put a distance out by, in voxels. */
const RIPPLE = 0.3;

/**
 * Beside the surface, the distance a smooth field gives by its own slope.
 * Measuring again reads the surface as flat pieces, which shows as ripples in
 * a hollow bend. Samples marked in `right` hold a true distance already and get
 * it back unchanged; without `sloped` only those are touched.
 */
export function keepSurface({ data, size: [a, b, c] }: DistanceGrid, soft: Float32Array, right?: Uint8Array, sloped = true): void {
  const steps = [1, a, a * b] as const;
  for (let z = 1; z < c - 1; z += 1)
    for (let y = 1; y < b - 1; y += 1)
      for (let x = 1; x < a - 1; x += 1) {
        const at = x + a * (y + b * z);
        if (!(Math.abs(data[at]!) < 1.5)) continue;
        if (right?.[at]) data[at] = soft[at]!;
        if (right?.[at] || !sloped) continue;
        const slope = Math.hypot(...steps.map((step) => (soft[at + step]! - soft[at - step]!) / 2));
        // Where two surfaces meet the field hardly slopes, and the measured distance is the better one.
        const value = soft[at]! / slope;
        if (slope > 0.3 && Math.abs(value) < 1.5 + RIPPLE) data[at] = value;
      }
}

/** The volumes of a name, or all of them. A name that is not there is refused. */
export function chooseVolumes({ volumes = [] }: Geometry, name: string): readonly Volume[] {
  if (volumes.length === 0) return volumes;
  const chosen = volumes.filter((volume) => !name || volume.name === name);
  if (chosen.length === 0)
    geometryError("volume-name", `no volume is named "${name}"; there is ${[...new Set(volumes.map((volume) => `"${volume.name}"`))].join(", ")}`);
  return chosen;
}

/** The same, for a node that works on distances: a density volume is refused. */
export function chooseDistances(geometry: Geometry, name: string, node: string): readonly Volume[] {
  const chosen = chooseVolumes(geometry, name);
  const fog = chosen.find((volume) => volume.class !== "distance");
  if (fog)
    geometryError("volume-class", `${node} works on distance volumes, and "${fog.name}" is a density volume. Turn it into distances with cascade.geo.ConvertVolume first, or choose another volume by Name`);
  return chosen;
}

function replaceDistances(geometry: Geometry, name: string, node: string, change: (volume: Volume) => Volume): Geometry {
  return replaceVolumes(geometry, chooseDistances(geometry, name, node), change);
}

/** The geometry with its chosen volumes replaced. Everything else is shared with the input. */
export function replaceVolumes(geometry: Geometry, chosen: readonly Volume[], change: (volume: Volume) => Volume): Geometry {
  const { volumes } = geometry;
  if (!volumes || chosen.length === 0) return geometry;
  const changed = volumes.map((volume) => (chosen.includes(volume) ? change(volume) : volume));
  return changed.every((volume, index) => volume === volumes[index]) ? geometry : createGeometry({ ...geometry, volumes: changed });
}

function shift({ data }: DistanceGrid, by: number): void {
  for (let at = 0; at < data.length; at += 1) data[at]! += by;
}

/** Distances outside are right after growing, and inside after shrinking, so each step measures the other side only. */
function offset(volume: Volume, operation: Exclude<ReshapeOperation, "shell">, by: number): Volume {
  const outwards = operation === "dilate" || operation === "close";
  const grid = openGrid(volume, outwards ? Math.ceil(by) + 3 : 2);
  if (!grid) return volume;
  const grow = (): void => {
    redistance(grid, 1);
    shift(grid, -by);
    redistance(grid, -1, -1);
  };
  /** False when nothing is left, and then there is nothing to grow back. */
  const shrink = (): boolean => {
    redistance(grid, -1);
    shift(grid, by);
    return redistance(grid, 1, 1);
  };
  if (operation === "dilate") grow();
  else if (operation === "erode") shrink();
  else if (operation === "close") {
    grow();
    shrink();
  } else if (shrink()) grow();
  return closeGrid(volume, grid);
}

function shell(volume: Volume, thickness: number, side: ShellSide): Volume {
  const middle = side === "inside" ? -thickness / 2 : side === "outside" ? thickness / 2 : 0;
  const grid = openGrid(volume, Math.ceil(middle + thickness / 2) + 3);
  if (!grid) return volume;
  redistance(grid);
  const { data } = grid;
  for (let at = 0; at < data.length; at += 1) data[at] = Math.abs(data[at]! - middle) - thickness / 2;
  redistance(grid, 0, -1);
  return closeGrid(volume, grid);
}

/**
 * A Gaussian blur of any width, in samples, at the same cost: three running
 * averages along each axis, whose end samples count in part so that the width
 * need not be whole. Past its edges the grid repeats its last sample.
 */
function blur(data: Float32Array, size: VolumeVector, width: number): void {
  // Three averages of this variance add up to the Gaussian's.
  const variance = (width * width) / 3;
  const whole = Math.floor((Math.sqrt(1 + 12 * variance) - 1) / 2);
  const part = ((2 * whole + 1) * (variance - (whole * (whole + 1)) / 3)) / (2 * ((whole + 1) ** 2 - variance));
  const total = 2 * whole + 1 + 2 * part;
  const [nx, ny, nz] = size;
  for (let axis = 0; axis < 3; axis += 1) {
    const n = size[axis]!, last = n - 1;
    const step = axis === 0 ? 1 : axis === 1 ? nx : nx * ny;
    let from = new Float64Array(n), to = new Float64Array(n);
    const lines = (nx * ny * nz) / n;
    for (let line = 0; line < lines; line += 1) {
      const start = axis === 0 ? line * nx : axis === 1 ? (line % nx) + Math.floor(line / nx) * nx * ny : line;
      for (let i = 0, at = start; i < n; i += 1, at += step) from[i] = data[at]!;
      for (let pass = 0; pass < 3; pass += 1) {
        let sum = 0;
        for (let i = -whole; i <= whole; i += 1) sum += from[i < 0 ? 0 : i > last ? last : i]!;
        for (let i = 0; i < n; i += 1) {
          const before = i - whole - 1, after = i + whole + 1;
          const next = from[after > last ? last : after]!;
          to[i] = (sum + part * (from[before < 0 ? 0 : before]! + next)) / total;
          sum += next - from[before + 1 < 0 ? 0 : before + 1]!;
        }
        [from, to] = [to, from];
      }
      for (let i = 0, at = start; i < n; i += 1, at += step) data[at] = from[i]!;
    }
  }
}
