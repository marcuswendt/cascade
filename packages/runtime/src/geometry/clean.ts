import { createGeometry, type Geometry } from "@cascade/contracts";

import { gather, gatherAttributes, gatherGroups } from "./delete.js";
import { primitiveKind } from "./primitives.js";

export interface CleanOptions {
  /** Remove points that no primitive uses, loose points included. */
  readonly unusedPoints: boolean;
  /**
   * Remove a corner that repeats the one before it, and a polygon left with
   * fewer than two points, or three when closed. Curves are never touched.
   */
  readonly degenerate: boolean;
}

/**
 * Remove what has no length or area. Corners and primitives keep their order,
 * and attributes and groups go with the elements that survive. A polygon that
 * loses a corner keeps its other attributes; the removed corner's vertex
 * attributes go with it.
 */
export function cleanGeometry(geometry: Geometry, options: CleanOptions): Geometry {
  const { pointCount, vertexCount, primitiveCount, topology } = geometry;
  const { vertexPoints, offsets, closed } = topology;
  const primitives: number[] = [];
  const vertices: number[] = [];
  const newOffsets: number[] = [0];
  for (let primitive = 0; primitive < primitiveCount; primitive += 1) {
    const start = offsets[primitive]!;
    const end = offsets[primitive + 1]!;
    const isPolygon = options.degenerate && primitiveKind(geometry, primitive) === "poly";
    const kept: number[] = [];
    for (let vertex = start; vertex < end; vertex += 1) {
      const previous = kept.length > 0 ? vertexPoints[kept[kept.length - 1]!] : -1;
      if (isPolygon && previous === vertexPoints[vertex]) continue;
      kept.push(vertex);
    }
    if (isPolygon && closed[primitive] && kept.length > 1 && vertexPoints[kept[kept.length - 1]!] === vertexPoints[kept[0]!])
      kept.pop();
    if (isPolygon && kept.length < (closed[primitive] ? 3 : 2)) continue;
    primitives.push(primitive);
    newOffsets.push(newOffsets[newOffsets.length - 1]! + kept.length);
    for (const vertex of kept) vertices.push(vertex);
  }

  const used = new Uint8Array(pointCount);
  for (const vertex of vertices) used[vertexPoints[vertex]!] = 1;
  const points: number[] = [];
  for (let point = 0; point < pointCount; point += 1) if (!options.unusedPoints || used[point]) points.push(point);
  if (points.length === pointCount && primitives.length === primitiveCount && vertices.length === vertexCount)
    return geometry;

  const renumbered = new Int32Array(pointCount);
  points.forEach((point, index) => {
    renumbered[point] = index;
  });
  return createGeometry({
    pointCount: points.length,
    point: gatherAttributes(geometry.point, points, pointCount),
    vertex: gatherAttributes(geometry.vertex, vertices, vertexCount),
    primitive: gatherAttributes(geometry.primitive, primitives, primitiveCount),
    detail: geometry.detail,
    topology: {
      vertexPoints: Int32Array.from(vertices, (vertex) => renumbered[vertexPoints[vertex]!]!),
      offsets: Int32Array.from(newOffsets),
      kinds: gather(topology.kinds, primitives, 1),
      closed: gather(closed, primitives, 1),
    },
    pointGroups: gatherGroups(geometry.pointGroups, points, {}),
    primitiveGroups: gatherGroups(geometry.primitiveGroups, primitives, {}),
  });
}
