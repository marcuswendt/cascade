import { createGeometry, emptyGeometry, PRIMITIVE_KINDS, type Geometry, type Volume, type VolumeVector } from "@cascade/contracts";

import { geometryError } from "./attributes.js";
import type { MeshBounds } from "./meshCheck.js";

/** How a new grid is laid around what it holds, by every node that makes a volume from something else. */
export interface GridOptions {
  /** Voxels along the solid's longest side. Not used when `voxelSize` is set. */
  readonly divisions?: number;
  /** World size of a voxel. Grids of one voxel size then share one world lattice. */
  readonly voxelSize?: number;
  /** Voxels around the solid, at least 1. */
  readonly padding?: number;
}

/** The grid around some bounds: whole voxels, with samples in their middles. */
export function gridFrame({ min, max }: MeshBounds, { divisions = 64, voxelSize, padding = 3 }: GridOptions) {
  if (!Number.isInteger(padding) || padding < 1) geometryError("volume-padding", `Padding must be a whole number of at least 1, not ${padding}.`);
  if (voxelSize === undefined && (!Number.isInteger(divisions) || divisions < 1)) geometryError("volume-divisions", `Divisions must be a whole number of at least 1, not ${divisions}.`);
  if (voxelSize !== undefined && !(voxelSize > 0 && voxelSize < Infinity)) geometryError("volume-voxel-size", `Voxel Size must be above zero, not ${voxelSize}.`);
  const extent = max.map((value, axis) => value - min[axis]!);
  const voxel = voxelSize ?? Math.max(...extent) / divisions;
  // Kept below what a size may hold, so that the refusal is about the limit.
  const cells = (count: number): number => Math.min(2 ** 31, Math.max(1, count)) + padding * 2;
  if (voxelSize === undefined) {
    // Centred, with slack so that rounding does not add a voxel.
    const size = extent.map((value) => cells(Math.ceil(value / voxel - 1e-6))) as unknown as VolumeVector;
    const origin = size.map((count, axis) => (min[axis]! + max[axis]!) / 2 - ((count - 1) / 2) * voxel) as unknown as VolumeVector;
    return { size, origin, voxel };
  }
  const first = min.map((value) => Math.floor(value / voxel));
  const size = max.map((value, axis) => cells(Math.ceil(value / voxel) - first[axis]!)) as unknown as VolumeVector;
  const origin = first.map((value) => (value - padding + 0.5) * voxel) as unknown as VolumeVector;
  return { size, origin, voxel };
}

/** One volume and nothing else, apart from detail attributes. */
export function volumeGeometry(volume: Volume, detail: Geometry["detail"]): Geometry {
  return createGeometry({
    ...emptyGeometry(3),
    detail,
    topology: {
      vertexPoints: new Int32Array(0),
      offsets: Int32Array.of(0, 0),
      kinds: Uint8Array.of(PRIMITIVE_KINDS.indexOf("volume")),
      closed: Uint8Array.of(0),
    },
    volumes: [volume],
  });
}
