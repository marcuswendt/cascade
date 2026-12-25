import type { Geometry } from "@cascade/contracts";

import { geometryError, positionSize, setAttribute, setDetail } from "./attributes.js";
import { faceAreaVector, positionReader } from "./faces.js";
import { primitiveKind, primitiveLength } from "./primitives.js";

export interface MeasureOptions {
  /** Primitive attribute `area`: zero for an open polygon. */
  readonly area: boolean;
  /** Primitive attribute `perimeter`: includes the closing edge of a closed polygon. */
  readonly perimeter: boolean;
  /** Detail attribute `volume` of the closed polygons. Needs 3D positions; 2D gets zero. */
  readonly volume: boolean;
}

/**
 * Write the size of each polygon as an attribute, as Houdini's Measure does.
 * Area is the length of the Newell area vector, so a bent polygon reads its
 * average plane. Volume sums the signed tetrahedra from the origin to each
 * fan triangle of the closed polygons, so it is positive when they face
 * outward and open polygons add nothing. Curves are refused.
 */
export function measureGeometry(geometry: Geometry, options: MeasureOptions): Geometry {
  const { primitiveCount, topology } = geometry;
  const { vertexPoints, offsets } = topology;
  for (let primitive = 0; primitive < primitiveCount; primitive += 1) {
    const kind = primitiveKind(geometry, primitive);
    if (kind !== "poly") geometryError("measure-kind", `primitive ${primitive} is a ${kind}; Measure takes polygons, so resample curves first`);
  }
  const position = positionReader(geometry);
  let result = geometry;
  if (options.area) {
    const area = new Float64Array(primitiveCount);
    for (let primitive = 0; primitive < primitiveCount; primitive += 1) {
      if (!topology.closed[primitive]) continue;
      const [x, y, z] = faceAreaVector(geometry, primitive, position);
      area[primitive] = Math.hypot(x, y, z);
    }
    result = setAttribute(result, "primitive", "area", { storage: "f64", size: 1, data: area });
  }
  if (options.perimeter) {
    const perimeter = new Float64Array(primitiveCount);
    for (let primitive = 0; primitive < primitiveCount; primitive += 1) perimeter[primitive] = primitiveLength(geometry, primitive);
    result = setAttribute(result, "primitive", "perimeter", { storage: "f64", size: 1, data: perimeter });
  }
  if (options.volume) {
    let volume = 0;
    if (positionSize(geometry) === 3) {
      for (let primitive = 0; primitive < primitiveCount; primitive += 1) {
        if (!topology.closed[primitive]) continue;
        const start = offsets[primitive]!;
        const count = offsets[primitive + 1]! - start;
        const origin = vertexPoints[start]!;
        for (let corner = 1; corner + 1 < count; corner += 1) {
          const b = vertexPoints[start + corner]!;
          const c = vertexPoints[start + corner + 1]!;
          volume += signedTetrahedron(position, origin, b, c);
        }
      }
    }
    result = setDetail(result, "volume", volume);
  }
  return result;
}

/** The signed volume of the tetrahedron from the origin to a triangle. */
function signedTetrahedron(position: (point: number, axis: number) => number, a: number, b: number, c: number): number {
  const ax = position(a, 0), ay = position(a, 1), az = position(a, 2);
  const bx = position(b, 0), by = position(b, 1), bz = position(b, 2);
  const cx = position(c, 0), cy = position(c, 1), cz = position(c, 2);
  return (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
}
