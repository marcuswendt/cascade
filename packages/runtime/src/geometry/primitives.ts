import type { Geometry, PrimitiveKind } from "@cascade/contracts";
import { BEZIER_STRIDE, PRIMITIVE_KINDS } from "@cascade/contracts";

import {
  geometryError,
  positionAttribute,
  positionSize,
} from "./attributes.js";
import { copyOnlyPoints, holdsSolidShape, packedBoxes } from "./packed.js";
import { volumeBounds } from "./volumes.js";

/** Topology and measurement reads that the operations share. */

export function primitiveKind(
  geometry: Geometry,
  primitive: number,
): PrimitiveKind {
  return PRIMITIVE_KINDS[geometry.topology.kinds[primitive]] ?? "poly";
}

export function isClosed(geometry: Geometry, primitive: number): boolean {
  return geometry.topology.closed[primitive] === 1;
}

/** True when the primitive's vertex run is a cubic Bézier chain. */
export function isBezier(geometry: Geometry, primitive: number): boolean {
  return primitiveKind(geometry, primitive) === "bezier";
}

/**
 * The cubic segments of a `bezier` primitive, each as the four point indices
 * `[anchor, handle, handle, anchor]`. A closed primitive's last segment wraps
 * to the first anchor. The arity is guaranteed by `createGeometry`, so this
 * needs no defensive branch.
 */
export function bezierSegments(
  geometry: Geometry,
  primitive: number,
): number[][] {
  const points = primitivePoints(geometry, primitive);
  const closed = isClosed(geometry, primitive);
  const count = closed
    ? points.length / BEZIER_STRIDE
    : (points.length - 1) / BEZIER_STRIDE;
  const segments: number[][] = [];
  for (let index = 0; index < count; index += 1) {
    const base = index * BEZIER_STRIDE;
    segments.push([
      points[base],
      points[base + 1],
      points[base + 2],
      points[(base + BEZIER_STRIDE) % points.length],
    ]);
  }
  return segments;
}

/** Half-open vertex range `[start, end)` of one primitive. */
function vertexRange(
  geometry: Geometry,
  primitive: number,
): readonly [number, number] {
  return [
    geometry.topology.offsets[primitive],
    geometry.topology.offsets[primitive + 1],
  ];
}

/** The point indices a primitive's vertices reference, in vertex order. */
export function primitivePoints(
  geometry: Geometry,
  primitive: number,
): number[] {
  const [start, end] = vertexRange(geometry, primitive);
  const points = new Array<number>(end - start);
  for (let vertex = start; vertex < end; vertex += 1)
    points[vertex - start] = geometry.topology.vertexPoints[vertex];
  return points;
}

/** A mask of the points no primitive references: the loose points, the dots. */
export function loosePointMask(geometry: Geometry): Uint8Array {
  const used = new Uint8Array(geometry.pointCount);
  for (const point of geometry.topology.vertexPoints) used[point] = 1;
  const loose = new Uint8Array(geometry.pointCount);
  for (let index = 0; index < loose.length; index += 1)
    loose[index] = used[index] ? 0 : 1;
  return loose;
}

export function distance(
  positions: ArrayLike<number>,
  size: number,
  a: number,
  b: number,
): number {
  let total = 0;
  for (let component = 0; component < size; component += 1) {
    const delta = positions[b * size + component] - positions[a * size + component];
    total += delta * delta;
  }
  return Math.sqrt(total);
}

/**
 * Cumulative arc lengths along one primitive, one entry per segment. A closed
 * primitive has one more segment than an open one, the one that returns to its
 * first point.
 *
 * Linear only. A `bezier` primitive is refused rather than measured along its
 * control polygon, because a length that is quietly 10% short is worse than one
 * that is missing: flatten the curve first, and see the note on the kind
 * vocabulary in `packages/contracts/src/geometry.ts`.
 */
export function arcLengths(geometry: Geometry, primitive: number): number[] {
  if (isBezier(geometry, primitive))
    geometryError(
      "curve-measure",
      `primitive ${primitive} is a bezier; arc length along a curve is not implemented`,
    );
  const position = positionAttribute(geometry);
  const size = position.size;
  const points = primitivePoints(geometry, primitive);
  const closed = isClosed(geometry, primitive);
  const segments = points.length < 2 ? 0 : closed ? points.length : points.length - 1;
  const cumulative = new Array<number>(segments);
  let total = 0;
  for (let segment = 0; segment < segments; segment += 1) {
    const from = points[segment];
    const to = points[(segment + 1) % points.length];
    total += distance(position.data, size, from, to);
    cumulative[segment] = total;
  }
  return cumulative;
}

export function primitiveLength(geometry: Geometry, primitive: number): number {
  const cumulative = arcLengths(geometry, primitive);
  return cumulative.length === 0 ? 0 : cumulative[cumulative.length - 1];
}

export function geometryLength(geometry: Geometry): number {
  let total = 0;
  for (let primitive = 0; primitive < geometry.primitiveCount; primitive += 1)
    total += primitiveLength(geometry, primitive);
  return total;
}

export interface Bounds {
  readonly min: readonly number[];
  readonly max: readonly number[];
}

/**
 * Axis-aligned bounds over every point, volume and packed copy (a point that
 * only places copies does not count, as it is gone once unpacked), or undefined
 * for an empty geometry. A volume makes them three-wide, and so does a copy
 * that reaches out of the plane. A turned copy's box may be a little large (see
 * `packedBoxes`).
 */
export function geometryBounds(geometry: Geometry): Bounds | undefined {
  const { volumes = [] } = geometry;
  if (geometry.pointCount === 0 && volumes.length === 0) return undefined;
  const position = positionAttribute(geometry);
  const width = positionSize(geometry);
  const copies = packedBoxes(geometry, geometryBounds);
  const deep = volumes.length > 0 || holdsSolidShape(geometry) || copies.some((box) => box.min[2] !== 0 || box.max[2] !== 0);
  const size = deep ? 3 : width;
  const min = new Array<number>(size).fill(Number.POSITIVE_INFINITY);
  const max = new Array<number>(size).fill(Number.NEGATIVE_INFINITY);
  const gone = geometry.packed && copyOnlyPoints(geometry);
  for (let point = 0; point < geometry.pointCount; point += 1)
    for (let component = gone?.[point] ? size : 0; component < size; component += 1) {
      const value = component < width ? position.data[point * width + component] : 0;
      if (value < min[component]) min[component] = value;
      if (value > max[component]) max[component] = value;
    }
  for (const box of [...volumes.map(volumeBounds), ...copies])
    for (let component = 0; component < size; component += 1) {
      min[component] = Math.min(min[component]!, box.min[component]!);
      max[component] = Math.max(max[component]!, box.max[component]!);
    }
  // Nothing stood anywhere: only copies of empty shapes.
  return min[0]! > max[0]! ? undefined : { min, max };
}
