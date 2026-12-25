import { createGeometry, PRIMITIVE_KINDS, type Geometry } from "@cascade/contracts";

import { geometryError } from "./attributes.js";
import { gatherAttributes } from "./delete.js";
import { primitiveKind } from "./primitives.js";

export interface FillHolesOptions {
  /** Holes with more edges than this stay open; zero fills every hole. */
  readonly maxSides: number;
}

/** One directed edge of a closed polygon, with the corners it runs between. */
interface HalfEdge {
  readonly from: number;
  readonly to: number;
  readonly primitive: number;
  readonly fromVertex: number;
  readonly toVertex: number;
}

/**
 * Close each hole in a surface of closed polygons with one polygon. A hole is
 * a loop of edges that only one polygon uses. The new polygon takes its
 * corners' vertex attributes from the polygon that bounds the hole, and its
 * primitive attributes from the first of those polygons. No point is added:
 * Houdini fans triangles from a new centre point, where this adds one polygon
 * per hole, which reads the same for a planar hole.
 *
 * Open curves are not surfaces, so they neither bound a hole nor get one.
 */
export function fillHoles(geometry: Geometry, { maxSides }: FillHolesOptions): Geometry {
  const { primitiveCount, vertexCount, topology } = geometry;
  const { vertexPoints, offsets } = topology;
  const directed = new Map<string, HalfEdge>();
  for (let primitive = 0; primitive < primitiveCount; primitive += 1) {
    const kind = primitiveKind(geometry, primitive);
    if (kind !== "poly") geometryError("fill-kind", `primitive ${primitive} is a ${kind}; Fill Holes takes polygons, so resample curves first`);
    if (!topology.closed[primitive]) continue;
    const start = offsets[primitive]!;
    const end = offsets[primitive + 1]!;
    const count = end - start;
    for (let index = 0; index < count; index += 1) {
      const from = vertexPoints[start + index]!;
      const toVertex = start + ((index + 1) % count);
      const to = vertexPoints[toVertex]!;
      directed.set(`${from},${to}`, { from, to, primitive, fromVertex: start + index, toVertex });
    }
  }

  // An edge with no partner is on a hole. Its reverse is what the new polygon uses.
  const boundary: HalfEdge[] = [];
  const endingAt = new Map<number, HalfEdge[]>();
  for (const edge of directed.values()) {
    if (edge.from === edge.to || directed.has(`${edge.to},${edge.from}`)) continue;
    boundary.push(edge);
    const list = endingAt.get(edge.to);
    if (list) list.push(edge);
    else endingAt.set(edge.to, [edge]);
  }

  const used = new Set<HalfEdge>();
  const loops: HalfEdge[][] = [];
  for (const first of boundary) {
    if (used.has(first)) continue;
    const loop: HalfEdge[] = [first];
    used.add(first);
    let current = first;
    let closed = false;
    for (;;) {
      // Walking back along the hole, the loop closes when it reaches where it began.
      if (loop.length >= 3 && current.from === first.to) {
        closed = true;
        break;
      }
      const next = (endingAt.get(current.from) ?? []).find((edge) => !used.has(edge));
      if (!next) break;
      loop.push(next);
      used.add(next);
      current = next;
    }
    if (!closed || (maxSides > 0 && loop.length > maxSides)) {
      for (const edge of loop) used.delete(edge);
      continue;
    }
    loops.push(loop);
  }
  if (loops.length === 0) return geometry;

  const added = loops.reduce((total, loop) => total + loop.length, 0);
  const newVertexPoints = new Int32Array(vertexCount + added);
  newVertexPoints.set(vertexPoints);
  const newOffsets = new Int32Array(primitiveCount + loops.length + 1);
  newOffsets.set(offsets);
  const newKinds = new Uint8Array(primitiveCount + loops.length);
  newKinds.set(topology.kinds);
  newKinds.fill(PRIMITIVE_KINDS.indexOf("poly"), primitiveCount);
  const newClosed = new Uint8Array(primitiveCount + loops.length);
  newClosed.set(topology.closed);
  newClosed.fill(1, primitiveCount);
  const vertexSources: number[] = Array.from({ length: vertexCount }, (_, vertex) => vertex);
  const primitiveSources: number[] = Array.from({ length: primitiveCount }, (_, primitive) => primitive);
  let vertex = vertexCount;
  loops.forEach((loop, index) => {
    const primitive = primitiveCount + index;
    for (const edge of loop) {
      newVertexPoints[vertex] = edge.to;
      vertexSources.push(edge.toVertex);
      vertex += 1;
    }
    newOffsets[primitive + 1] = newOffsets[primitive]! + loop.length;
    primitiveSources.push(loop[0]!.primitive);
  });

  const primitiveGroups = Object.fromEntries(
    Object.entries(geometry.primitiveGroups).map(([name, mask]) => {
      const grown = new Uint8Array(primitiveCount + loops.length);
      grown.set(mask);
      return [name, grown] as const;
    }),
  );
  return createGeometry({
    pointCount: geometry.pointCount,
    point: geometry.point,
    vertex: gatherAttributes(geometry.vertex, vertexSources, vertexCount),
    primitive: gatherAttributes(geometry.primitive, primitiveSources, primitiveCount),
    detail: geometry.detail,
    topology: { vertexPoints: newVertexPoints, offsets: newOffsets, kinds: newKinds, closed: newClosed },
    pointGroups: geometry.pointGroups,
    primitiveGroups,
  });
}
