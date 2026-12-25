import type { Geometry, Mat4 } from "@cascade/contracts";

import { getPosition, numericAttribute, readElement } from "./attributes.js";
import { combine, cross, unit } from "./vectors.js";

/** Target attributes that place a copy. They describe the target, so a 3D copy
 *  does not carry them: a transferred `N` would be a wrong surface normal. */
export const PLACING_ATTRIBUTES: ReadonlySet<string> = new Set([
  "transform", "orient", "N", "up", "pscale", "scale", "rot", "trans", "pivot",
]);

type Columns = readonly (readonly number[])[];

const IDENTITY: Columns = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const spatial = ([x = 0, y = 0, z = 0]: readonly number[]): number[] => [x, y, z];

/** Where an x, y, z, w quaternion of any length sends each axis. A zero one,
 *  which a merge writes for points that had none, turns nothing. */
function turned(quaternion: readonly number[]): Columns {
  const length = Math.hypot(...quaternion);
  if (length === 0) return IDENTITY;
  const [x, y, z, w] = quaternion.map((part) => part / length) as [number, number, number, number];
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)],
    [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)],
    [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)],
  ];
}

/** +Z along `direction` and +Y towards `up`. With no usable `up`, the smallest
 *  turn from +Z; straight back is a half turn about Y. */
function aimed(direction: readonly number[], up: readonly number[] | undefined): Columns {
  const z = unit(direction);
  if (z === undefined) return IDENTITY;
  const side = up && unit(up);
  const x = side && cross(side, z);
  // Below this the two are parallel and the side they give is rounding noise.
  if (x && Math.hypot(...x) > 1e-9) {
    const across = unit(x)!;
    return [across, cross(z, across), z];
  }
  if (z[2]! < -1 + 1e-12) return [[-1, 0, 0], [0, 1, 0], [0, 0, -1]];
  return turned([-z[1]!, z[0]!, 0, 1 + z[2]!]);
}

/**
 * The matrix that puts a copy on each target point, by Houdini's instancing
 * attributes in its order: move `pivot` to the origin; then `transform` alone,
 * or `pscale` times `scale`, then `orient`, else `N` (else `v`) with `up`, then
 * `rot`; then move to `P` plus `trans`. Quaternions are x, y, z, w, and
 * `transform` is 9 or 16 numbers, each axis' destination in turn. A 2-wide
 * vector is read as z = 0. Without `useAttributes` a copy is only moved to `P`.
 */
export function targetMatrices(target: Geometry, useAttributes: boolean): (index: number) => Mat4 {
  const reader = (name: string, sizes: readonly number[]) => {
    const attribute = useAttributes
      ? numericAttribute(target.point[name], `point.${name}`, sizes)
      : undefined;
    return (index: number) => attribute && readElement(attribute, index);
  };
  const transform = reader("transform", [9, 16]);
  const orient = reader("orient", [4]);
  const normal = reader("N", [2, 3]);
  const velocity = reader("v", [2, 3]);
  const up = reader("up", [2, 3]);
  const rot = reader("rot", [4]);
  const pscale = reader("pscale", [1]);
  const scale = reader("scale", [3]);
  const trans = reader("trans", [2, 3]);
  const pivot = reader("pivot", [2, 3]);

  return (index) => {
    const matrix = transform(index);
    let columns: Columns;
    let offset = [0, 0, 0];
    if (matrix) {
      const stride = matrix.length === 16 ? 4 : 3;
      columns = [0, 1, 2].map((axis) => matrix.slice(axis * stride, axis * stride + 3));
      if (stride === 4) offset = matrix.slice(12, 15);
    } else {
      const quaternion = orient(index);
      const direction = normal(index) ?? velocity(index);
      columns = quaternion
        ? turned(quaternion)
        : direction
          ? aimed(spatial(direction), up(index) && spatial(up(index)!))
          : IDENTITY;
      const extra = rot(index);
      if (extra) {
        const further = turned(extra);
        columns = columns.map((column) => combine(further, column));
      }
      const uniform = pscale(index)?.[0] ?? 1;
      const sizes = scale(index) ?? [1, 1, 1];
      columns = columns.map((column, axis) => column.map((part) => part * uniform * sizes[axis]!));
    }
    const position = spatial(getPosition(target, index));
    const extraMove = spatial(trans(index) ?? []);
    const back = combine(columns, pivot(index) ?? []);
    const [x, y, z] = columns as [number[], number[], number[]];
    const at = position.map((part, axis) => part + extraMove[axis]! + offset[axis]! - back[axis]!);
    return [...x, 0, ...y, 0, ...z, 0, ...at, 1] as unknown as Mat4;
  };
}
