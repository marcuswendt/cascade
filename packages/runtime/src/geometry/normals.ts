import type { AttributeSet, ElementLevel, Geometry } from "@cascade/contracts";
import { createGeometry, isStringAttribute } from "@cascade/contracts";

import { geometryError } from "./attributes.js";
import { faceAreaVector, isFace, positionReader } from "./faces.js";

export type NormalWeighting = "angle" | "area" | "equal";

export interface NormalOptions {
  /** Which level carries `N`. Vertices can hold a crease; points cannot. */
  readonly level?: ElementLevel;
  /** Degrees. Vertex level only: a sharper edge than this stays hard. */
  readonly cuspAngle?: number;
  readonly weighting?: NormalWeighting;
  readonly reverse?: boolean;
}

/**
 * Compute unit `N` from the faces, by Houdini's Normal. `N` is removed from the
 * other levels, so a stale one cannot win over the new one downstream. An
 * element no face gives a direction to keeps the `N` it had at this level, or
 * gets zero.
 */
export function computeNormals(
  geometry: Geometry,
  options: NormalOptions = {},
): Geometry {
  const level = options.level ?? "vertex";
  const weighting = options.weighting ?? "angle";
  const cuspAngle = options.cuspAngle ?? 60;
  if (!Number.isFinite(cuspAngle))
    geometryError("cusp-angle", "cusp angle must be finite");
  const { vertexPoints, offsets } = geometry.topology;
  const { pointCount, vertexCount, primitiveCount } = geometry;
  const position = positionReader(geometry);
  const elements = { point: pointCount, vertex: vertexCount, primitive: primitiveCount }[level];
  const result = new Float64Array(elements * 3);

  const faceNormals = new Float64Array(primitiveCount * 3);
  const faceOfVertex = new Int32Array(vertexCount).fill(-1);
  const weights = new Float64Array(vertexCount);
  for (let primitive = 0; primitive < primitiveCount; primitive += 1) {
    if (!isFace(geometry, primitive)) continue;
    const vector = faceAreaVector(geometry, primitive, position);
    const area = Math.hypot(...vector);
    if (area === 0) continue;
    for (let axis = 0; axis < 3; axis += 1)
      faceNormals[primitive * 3 + axis] = vector[axis]! / area;
    const start = offsets[primitive]!;
    const end = offsets[primitive + 1]!;
    for (let vertex = start; vertex < end; vertex += 1) {
      faceOfVertex[vertex] = primitive;
      weights[vertex] =
        weighting === "equal"
          ? 1
          : weighting === "area"
            ? area
            : cornerAngle(
                position,
                vertexPoints[vertex > start ? vertex - 1 : end - 1]!,
                vertexPoints[vertex]!,
                vertexPoints[vertex + 1 < end ? vertex + 1 : start]!,
              );
    }
  }

  if (level === "primitive") result.set(faceNormals);
  else if (level === "point") {
    for (let vertex = 0; vertex < vertexCount; vertex += 1)
      accumulate(result, vertexPoints[vertex]!, faceNormals, faceOfVertex[vertex]!, weights[vertex]!);
  } else {
    // Vertices grouped by point: each one gathers the neighbours within the
    // cusp angle of its own face.
    const start = new Int32Array(pointCount + 1);
    for (const point of vertexPoints) start[point + 1]! += 1;
    for (let point = 0; point < pointCount; point += 1) start[point + 1]! += start[point]!;
    const cursor = start.slice();
    const around = new Int32Array(vertexCount);
    vertexPoints.forEach((point, vertex) => {
      around[cursor[point]!++] = vertex;
    });
    // The slack keeps faces at exactly the cusp angle together.
    const limit = Math.cos((Math.min(Math.max(cuspAngle, 0), 180) * Math.PI) / 180) - 1e-9;
    for (let vertex = 0; vertex < vertexCount; vertex += 1) {
      const own = faceOfVertex[vertex]!;
      if (own < 0) continue;
      const point = vertexPoints[vertex]!;
      for (let index = start[point]!; index < start[point + 1]!; index += 1) {
        const other = faceOfVertex[around[index]!]!;
        if (other < 0) continue;
        const cosine =
          faceNormals[own * 3]! * faceNormals[other * 3]! +
          faceNormals[own * 3 + 1]! * faceNormals[other * 3 + 1]! +
          faceNormals[own * 3 + 2]! * faceNormals[other * 3 + 2]!;
        if (cosine >= limit)
          accumulate(result, vertex, faceNormals, other, weights[around[index]!]!);
      }
    }
  }

  const existing = geometry[level].N;
  const kept =
    existing && !isStringAttribute(existing) && existing.size === 3
      ? existing.data
      : undefined;
  const sign = options.reverse ? -1 : 1;
  for (let element = 0; element < elements; element += 1) {
    const base = element * 3;
    const length = Math.hypot(result[base]!, result[base + 1]!, result[base + 2]!);
    for (let axis = 0; axis < 3; axis += 1)
      result[base + axis] =
        length > 1e-12
          ? (sign * result[base + axis]!) / length
          : (kept?.[base + axis] ?? 0);
  }

  const without = ({ N: _stale, ...rest }: AttributeSet): AttributeSet => rest;
  const sets = {
    point: without(geometry.point),
    vertex: without(geometry.vertex),
    primitive: without(geometry.primitive),
  };
  return createGeometry({
    ...geometry,
    ...sets,
    [level]: { ...sets[level], N: { storage: "f64", size: 3, data: result } },
  });
}

function accumulate(
  into: Float64Array,
  element: number,
  normals: Float64Array,
  face: number,
  weight: number,
): void {
  if (face < 0) return;
  for (let axis = 0; axis < 3; axis += 1)
    into[element * 3 + axis]! += normals[face * 3 + axis]! * weight;
}

function cornerAngle(
  position: (point: number, axis: number) => number,
  previous: number,
  corner: number,
  next: number,
): number {
  let dot = 0;
  let a = 0;
  let b = 0;
  for (let axis = 0; axis < 3; axis += 1) {
    const u = position(previous, axis) - position(corner, axis);
    const v = position(next, axis) - position(corner, axis);
    dot += u * v;
    a += u * u;
    b += v * v;
  }
  return a > 0 && b > 0
    ? Math.acos(Math.min(1, Math.max(-1, dot / Math.sqrt(a * b))))
    : 0;
}
