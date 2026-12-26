import { createGeometry, createVolume, volumeArray, type Geometry, type Volume, type VolumeVector } from "@cascade/contracts";

import { geometryError } from "./attributes.js";
import { deleteElements } from "./delete.js";
import { closeGrid, MARGIN, openGrid, redistance, type DistanceGrid, type GridBox } from "./distanceGrid.js";
import { mergeGeometries } from "./merge.js";
import { chooseDistances, keepSurface } from "./reshapeVolume.js";
import type { SolidOperation } from "./solidKernel.js";
import { sampleGrid, type Lattice } from "./sampleGrid.js";
import { insideBox } from "./volumeToMesh.js";
import { volumeReader } from "./volumes.js";

export interface CombineVolumesOptions {
  readonly operation?: SolidOperation;
  /** About how wide the join is rounded, in world units. 0 is a hard edge. */
  readonly blend?: number;
  /** Only volumes of this name, on both sides. Empty means every volume. */
  readonly name?: string;
}

/**
 * The distance volumes of A and those of B, each side united, as one distance
 * volume. It takes the place of A's first volume, on that volume's axes and at
 * the finest voxel size of all. Everything else in A and then in B is kept, as
 * a merge would keep it.
 */
export function combineVolumes(a: Geometry, b: Geometry, { operation = "union", blend = 0, name = "" }: CombineVolumesOptions = {}): Geometry {
  if (!(blend >= 0) || !Number.isFinite(blend))
    geometryError("blend", "the blend must be a finite number of 0 or more");
  const sides = [a, b].map((geometry) => chooseDistances(geometry, name, "VolumeCombine"));
  const first = sides[0]![0] ?? sides[1]![0];
  if (!first) return mergeGeometries([a, b]);
  const result = combine(sides[0]!, sides[1]!, operation, blend, first);
  const carrier = sides[0]!.length > 0 ? 0 : 1;
  return mergeGeometries([a, b].map((geometry, side) => {
    const chosen = new Set(sides[side]);
    const read = volumeReader(geometry);
    /** One volume primitive stays, to carry the result with the attributes it had. */
    let spare = side === carrier;
    const place = geometry.volumes?.findIndex((volume) => chosen.has(volume)) ?? -1;
    const mask = Uint8Array.from({ length: geometry.primitiveCount }, (_, primitive) => {
      const volume = read(primitive);
      if (!volume || !chosen.has(volume)) return 0;
      if (!spare) return 1;
      spare = false;
      return 0;
    });
    const rest = mask.includes(1) ? deleteElements(geometry, "primitive", mask) : geometry;
    return side === carrier ? createGeometry({ ...rest, volumes: rest.volumes!.map((volume, index) => (index === place ? result : volume)) }) : rest;
  }));
}

function combine(a: readonly Volume[], b: readonly Volume[], operation: SolidOperation, blend: number, first: Volume): Volume {
  const solid = (volume: Volume): boolean => insideBox(volume, 0) !== null;
  const [left, right] = [a.filter(solid), b.filter(solid)];
  if (operation === "union" ? left.length + right.length === 0 : left.length === 0 || (operation === "intersect" && right.length === 0))
    return nothing(first);
  // One side alone has no join, so nothing is blended.
  const alone = left.length === 0 ? right : right.length === 0 ? left : null;
  if (alone?.length === 1) return alone[0]!.name === first.name ? alone[0]! : createVolume({ ...alone[0]!, name: first.name });

  const all = [...left, ...right];
  const { origin, axes } = all[0]!;
  const lattice: Lattice = { origin, axes, voxelSize: Math.min(...all.map(({ voxelSize }) => voxelSize)) };
  const width = alone ? 0 : blend / lattice.voxelSize;
  const [leftBox, rightBox] = [left, right].map((side) => around(side.map((volume) => boxOn(lattice, volume, insideBox(volume, 0)!))));
  // A blend adds at most a sixth of its width to a union, and only ever takes away from the others.
  const box = operation === "subtract" ? leftBox! : operation === "intersect" ? shared(leftBox!, rightBox!) : around([leftBox!, rightBox!]);
  const extra = MARGIN + (operation === "union" ? Math.ceil(width / 6) : 0);
  const start = box.min.map((v) => Math.floor(v) - extra) as unknown as VolumeVector;
  const size = box.max.map((v, axis) => Math.ceil(v) + extra - start[axis]! + 1) as unknown as VolumeVector;
  if (box.min.some((v, axis) => v > box.max[axis]!)) return nothing(first);

  // Refused here when too large, before any grid is opened.
  const data = volumeArray(size, lattice.voxelSize);
  const target = { size, start, data };
  if (alone) unite(alone, lattice, target, 0, null, true);
  else {
    // A blend reads distances outside a solid only where it adds to the other: in a union, and round what is cut away.
    const whole = { min: start, max: start.map((v, axis) => v + size[axis]! - 1) };
    // The joined surface lies up to a sixth of the width off one solid, and there the other may be a width further.
    const reach = (7 / 6) * blend, near = (7 / 6) * width;
    const beside = (other: GridBox): GridBox => shared(whole, { min: other.min.map((v) => v - near), max: other.max.map((v) => v + near) });
    unite(left, lattice, target, operation === "union" ? reach : 0, beside(rightBox!), blend > 0);
    const other: DistanceGrid = { size, start, data: new Float32Array(data.length) };
    unite(right, lattice, other, operation === "intersect" ? 0 : reach, beside(leftBox!), blend > 0);
    join(target, other.data, operation, width);
  }
  if (!insideBox({ size, data, class: "distance" }, 0)) return nothing(first);
  return closeGrid({ ...first, ...lattice }, target);
}

/** One sample, outside. */
function nothing(first: Volume): Volume {
  return createVolume({ ...first, size: [1, 1, 1], data: Float32Array.of(first.voxelSize) });
}

function around(boxes: readonly GridBox[]): GridBox {
  return {
    min: [0, 1, 2].map((axis) => Math.min(...boxes.map(({ min }) => min[axis]!), Infinity)),
    max: [0, 1, 2].map((axis) => Math.max(...boxes.map(({ max }) => max[axis]!), -Infinity)),
  };
}

function shared(a: GridBox, b: GridBox): GridBox {
  return { min: a.min.map((v, axis) => Math.max(v, b.min[axis]!)), max: a.max.map((v, axis) => Math.min(v, b.max[axis]!)) };
}

/** Bounds on one lattice, in samples of another. */
function boxOn(to: Lattice, from: Lattice, { min, max }: GridBox): GridBox {
  const corners = Array.from({ length: 8 }, (_, corner) => {
    const at = [0, 1, 2].map((axis) => (corner >> axis & 1 ? max[axis]! : min[axis]!));
    const away = from.origin.map((value, i) =>
      value - to.origin[i]! + from.voxelSize * (at[0]! * from.axes[i]! + at[1]! * from.axes[3 + i]! + at[2]! * from.axes[6 + i]!));
    // Rounding must not add a layer to grids that match.
    return [0, 3, 6].map((row) =>
      Number(((away[0]! * to.axes[row]! + away[1]! * to.axes[row + 1]! + away[2]! * to.axes[row + 2]!) / to.voxelSize).toFixed(4)));
  });
  return around(corners.map((corner) => ({ min: corner, max: corner })));
}

/** The hard union of one side's volumes, written into `target`, with distances right for `reach` around them inside the bounds `within`. `exact` makes it a true distance where volumes overlap. */
function unite(volumes: readonly Volume[], lattice: Lattice, target: DistanceGrid, reach: number, within: GridBox | null, exact: boolean): void {
  volumes.forEach((volume, index) => {
    const source = reachOut(volume, reach, within && boxOn(volume, lattice, within));
    if (index === 0) return sampleGrid(volume, source, lattice, target);
    const next: DistanceGrid = { ...target, data: new Float32Array(target.data.length) };
    sampleGrid(volume, source, lattice, next);
    if (exact) return join(target, next.data, "union", 0);
    const { data } = target;
    for (let at = 0; at < data.length; at += 1) if (next.data[at]! < data[at]!) data[at] = next.data[at]!;
  });
}

/**
 * A volume in voxels, with true distances for at least `reach` around its
 * solid, as far as the bounds `within`. The samples it came with are kept as they
 * are.
 */
function reachOut(volume: Volume, reach: number, within: GridBox | null): DistanceGrid {
  const { size: [a, b, c], voxelSize, data } = volume;
  const grid = openGrid(volume, Math.max(MARGIN, Math.ceil(reach / voxelSize) + 2), within ?? undefined)!;
  if (reach === 0 || grid.data.length === data.length) return grid;
  const box = insideBox(volume, 0)!;
  // Where the solid ran into the edge it is closed there, so its inside is measured too.
  const closed = box.min.some((v) => v < 0) || box.max.some((v, axis) => v >= volume.size[axis]!);
  redistance(grid, closed ? 0 : 1);
  if (closed) return grid;
  const [x, y, z] = grid.start.map((v) => -v) as [number, number, number];
  for (let k = 0, from = 0; k < c; k += 1)
    for (let j = 0; j < b; j += 1) {
      const row = x + grid.size[0] * (y + j + grid.size[1] * (z + k));
      for (let i = 0; i < a; i += 1, from += 1) grid.data[row + i] = data[from]! / voxelSize;
    }
  return grid;
}

/**
 * Two distances made one, in place, and measured again.
 *
 * The blend is the cubic smooth minimum `min(p, q) - w/6 * max(0, 1 - |p - q|/w)^3`.
 * It is the plain minimum wherever the two distances differ by `w` or more, so
 * a surface moves only where the other solid is nearer than `w`. It treats p
 * and q alike, and its first and second derivatives are continuous, so light
 * runs over the join without a visible line. The other operations are the same
 * formula with signs turned: A and B is not (not A or not B).
 */
function join(grid: DistanceGrid, other: Float32Array, operation: SolidOperation, width: number): void {
  const { data } = grid;
  const flipA = operation === "union" ? 1 : -1;
  const flipB = operation === "intersect" ? -1 : 1;
  /** Samples whose nearest surface is one solid's own and is still there: the distance is right already. */
  const right = new Uint8Array(data.length);
  for (let at = 0; at < data.length; at += 1) {
    const p = flipA * data[at]!, q = flipB * other[at]!;
    const least = p < q ? p : q;
    const near = width > 0 ? 1 - Math.abs(p - q) / width : 0;
    if (near > 0) data[at] = flipA * (least - (width / 6) * near * near * near);
    else {
      data[at] = flipA * least;
      if (least >= 0 || p + q >= 0) right[at] = 1;
    }
  }
  const joined = data.slice();
  // Past a hard join, the side the solids shared only looks like a distance.
  redistance(grid, 0, width > 0 ? 0 : operation === "union" ? -1 : 1);
  keepSurface(grid, joined, right, width >= NARROWEST_BLEND);
}

/** Below this many voxels a blend bends too sharply for its slope to be read from the samples. */
const NARROWEST_BLEND = 4;
