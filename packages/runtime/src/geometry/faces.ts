import { PRIMITIVE_KINDS, type Geometry } from "@cascade/contracts";

import { positionAttribute } from "./attributes.js";

/** Shared reads over faces: closed `poly` primitives of three or more vertices. */

const POLY = PRIMITIVE_KINDS.indexOf("poly");

export function isFace(geometry: Geometry, primitive: number): boolean {
  const { kinds, closed, offsets } = geometry.topology;
  return (
    kinds[primitive] === POLY &&
    closed[primitive] === 1 &&
    offsets[primitive + 1]! - offsets[primitive]! >= 3
  );
}

/** A reader of positions as three numbers; a 2-wide `P` lies at z = 0. */
export function positionReader(
  geometry: Geometry,
): (point: number, axis: number) => number {
  const { data, size } = positionAttribute(geometry);
  return (point, axis) => (axis < size ? data[point * size + axis]! : 0);
}

/**
 * A face's area vector (Newell): along the outward normal, as long as the area.
 * Exact for a planar polygon of any shape, and the average for a bent one.
 */
export function faceAreaVector(
  geometry: Geometry,
  primitive: number,
  position: (point: number, axis: number) => number,
): [number, number, number] {
  const { vertexPoints, offsets } = geometry.topology;
  const start = offsets[primitive]!;
  const end = offsets[primitive + 1]!;
  const origin = vertexPoints[start]!;
  const ox = position(origin, 0);
  const oy = position(origin, 1);
  const oz = position(origin, 2);
  let x = 0;
  let y = 0;
  let z = 0;
  let ax = 0;
  let ay = 0;
  let az = 0;
  for (let vertex = start + 1; vertex < end; vertex += 1) {
    const point = vertexPoints[vertex]!;
    const bx = position(point, 0) - ox;
    const by = position(point, 1) - oy;
    const bz = position(point, 2) - oz;
    x += ay * bz - az * by;
    y += az * bx - ax * bz;
    z += ax * by - ay * bx;
    ax = bx;
    ay = by;
    az = bz;
  }
  return [x / 2, y / 2, z / 2];
}
