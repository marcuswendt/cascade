import type { Volume } from "@cascade/contracts";

import type { DistanceGrid } from "./distanceGrid.js";

/** Where a grid's samples lie, without saying how many there are. */
export type Lattice = Pick<Volume, "origin" | "axes" | "voxelSize">;

/** How far two grids' samples may be apart, in voxels, and still count as the same places. */
const SAME_PLACE = 1e-3;

/**
 * Read a grid at every sample of another, into `target`, in the target's
 * voxels. `source` was opened from a volume on lattice `from`, and has outside
 * samples all round.
 *
 * Samples that lie on top of each other are copied. Any others are read with
 * Catmull-Rom cubics, which keep a curved surface smooth where straight
 * blending would flatten it between samples. Past the source's edge a value is
 * only sure to be outside and no nearer than the edge.
 */
export function sampleGrid(from: Lattice, source: DistanceGrid, to: Lattice, target: DistanceGrid): void {
  const { size: [nx, ny, nz], data, start } = source;
  const { size: [mx, my, mz], data: result, start: first } = target;
  const ratio = to.voxelSize / from.voxelSize;
  const dot = (axis: number, x: number, y: number, z: number): number =>
    from.axes[axis * 3]! * x + from.axes[axis * 3 + 1]! * y + from.axes[axis * 3 + 2]! * z;
  // Source sample = turn * target sample + offset.
  const turn = [0, 1, 2].map((axis) => [0, 1, 2].map((other) =>
    ratio * dot(axis, to.axes[other * 3]!, to.axes[other * 3 + 1]!, to.axes[other * 3 + 2]!)));
  const offset = [0, 1, 2].map((axis) =>
    dot(axis, to.origin[0] - from.origin[0], to.origin[1] - from.origin[1], to.origin[2] - from.origin[2]) / from.voxelSize
    - start[axis]! + turn[axis]!.reduce((sum, value, other) => sum + value * first[other]!, 0));
  const longest = Math.max(mx, my, mz);
  const same = turn.every((row, axis) => row.every((value, other) => Math.abs(value - (axis === other ? 1 : 0)) * longest < SAME_PLACE))
    && offset.every((value) => Math.abs(value - Math.round(value)) < SAME_PLACE);
  if (same) for (let axis = 0; axis < 3; axis += 1) {
    offset[axis] = Math.round(offset[axis]!);
    turn[axis] = [0, 1, 2].map((other) => (axis === other ? 1 : 0));
  }
  const [[xi, xj, xk], [yi, yj, yk], [zi, zj, zk]] = turn as [number[], number[], number[]] as unknown as [[number, number, number], [number, number, number], [number, number, number]];
  const [ox, oy, oz] = offset as [number, number, number];
  const slice = nx * ny;
  const clamp = (value: number, n: number): number => (value < 0 ? 0 : value > n - 1 ? n - 1 : value);
  const wx = new Float64Array(4), wy = new Float64Array(4), wz = new Float64Array(4);
  const ix = new Int32Array(4), iy = new Int32Array(4), iz = new Int32Array(4);
  for (let k = 0, at = 0; k < mz; k += 1)
    for (let j = 0; j < my; j += 1)
      for (let i = 0; i < mx; i += 1, at += 1) {
        const x = xi * i + xj * j + xk * k + ox;
        const y = yi * i + yj * j + yk * k + oy;
        const z = zi * i + zj * j + zk * k + oz;
        const cx = clamp(x, nx), cy = clamp(y, ny), cz = clamp(z, nz);
        let value = 0;
        if (same) value = data[cx + nx * cy + slice * cz]!;
        else {
          weigh(cx, nx, wx, ix, 1);
          weigh(cy, ny, wy, iy, nx);
          weigh(cz, nz, wz, iz, slice);
          for (let c = 0; c < 4; c += 1)
            for (let b = 0; b < 4; b += 1) {
              const row = iz[c]! + iy[b]!;
              value += wz[c]! * wy[b]! * (wx[0]! * data[row + ix[0]!]! + wx[1]! * data[row + ix[1]!]! + wx[2]! * data[row + ix[2]!]! + wx[3]! * data[row + ix[3]!]!);
            }
        }
        if (x !== cx || y !== cy || z !== cz) value = Math.sqrt(value * value + (x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2);
        result[at] = value / ratio;
      }
}

/** The four samples around a place on one axis, and how much each counts. */
function weigh(at: number, n: number, weights: Float64Array, places: Int32Array, step: number): void {
  const cell = Math.min(Math.floor(at), Math.max(0, n - 2)), t = at - cell;
  weights[0] = t * (-0.5 + t * (1 - 0.5 * t));
  weights[1] = 1 + t * t * (1.5 * t - 2.5);
  weights[2] = t * (0.5 + t * (2 - 1.5 * t));
  weights[3] = t * t * (0.5 * t - 0.5);
  for (let tap = 0; tap < 4; tap += 1) places[tap] = step * Math.min(n - 1, Math.max(0, cell + tap - 1));
}
