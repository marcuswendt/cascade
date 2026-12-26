import { attributeArrayFrom, POSITION_ATTRIBUTE, type Geometry } from "@cascade/contracts";

import { noiseSource, type NoiseOptions } from "./attributeFill.js";
import { geometryError, numericAttribute, removeAttribute, setAttribute } from "./attributes.js";
import { positionReader } from "./faces.js";
import { computeNormals } from "./normals.js";
import { unit } from "./vectors.js";

export interface MountainOptions extends NoiseOptions {
  /** Along each point's normal, along one direction, or every way at once. */
  readonly along?: "normal" | "direction" | "all";
  readonly direction?: readonly number[];
  /** A point mask: the others stay. */
  readonly group?: Uint8Array;
}

/**
 * Move points by noise. The normal is the point's own `N`, or one computed from
 * the faces; a point without either stays. The result is always 3D, and `N` is
 * dropped because the surface it described is gone.
 */
export function mountainGeometry(geometry: Geometry, options: MountainOptions): Geometry {
  const { along = "normal", direction = [0, 1, 0], amplitude = 1, group } = options;
  if (!Number.isFinite(amplitude)) geometryError("mountain-amplitude", "Amplitude must be finite");
  const fixed = unit(direction);
  if (along === "direction" && !fixed) geometryError("mountain-direction", "Direction must have a length above zero");
  const read = positionReader(geometry);
  const noise = noiseSource(geometry, "point", along === "all" ? 3 : 1, options);
  const own = numericAttribute(geometry.point.N, "point.N", [3]);
  const normals = along === "normal" ? (own ?? numericAttribute(computeNormals(geometry, { level: "point" }).point.N, "point.N", [3])) : undefined;
  const places = new Float64Array(geometry.pointCount * 3);
  for (let point = 0; point < geometry.pointCount; point += 1) {
    const move = !group || group[point] ? (noise(point) as number[]) : [0, 0, 0];
    const way = normals ? (unit([0, 1, 2].map((axis) => normals.data[point * 3 + axis]!)) ?? [0, 0, 0]) : fixed;
    for (let axis = 0; axis < 3; axis += 1)
      places[point * 3 + axis] = read(point, axis) + (along === "all" ? move[axis]! : move[0]! * way![axis]!);
  }
  const storage = geometry.point[POSITION_ATTRIBUTE]?.storage === "f32" ? "f32" : "f64";
  let result = setAttribute(geometry, "point", POSITION_ATTRIBUTE, { storage, size: 3, data: attributeArrayFrom(storage, places) });
  for (const level of ["point", "vertex", "primitive"] as const) if (result[level].N) result = removeAttribute(result, level, "N");
  return result;
}
