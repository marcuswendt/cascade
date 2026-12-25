import type { Geometry } from "@cascade/contracts";

import { checkAttributeName, geometryError, setAttribute } from "./attributes.js";
import { primitiveKind } from "./primitives.js";

export type ConnectivityBy = "point" | "edge";

export interface ConnectivityOptions {
  /** Primitive attribute that receives the piece number. */
  readonly name: string;
  /** Polygons are joined when they share a point, or only when they share an edge. */
  readonly by: ConnectivityBy;
}

/**
 * Number each connected piece of polygons, from 0, in the order their first
 * polygon appears. A later node can then select or delete one piece at a time.
 * Curves are refused rather than joined through their handles.
 */
export function connectPrimitives(geometry: Geometry, { name, by }: ConnectivityOptions): Geometry {
  checkAttributeName(name);
  const { pointCount, primitiveCount, topology } = geometry;
  const { vertexPoints, offsets, closed } = topology;
  const parent = Int32Array.from({ length: primitiveCount }, (_, primitive) => primitive);
  const find = (primitive: number): number => {
    let root = primitive;
    while (parent[root] !== root) root = parent[root]!;
    let walker = primitive;
    while (parent[walker] !== root) {
      const next = parent[walker]!;
      parent[walker] = root;
      walker = next;
    }
    return root;
  };
  const join = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };

  const pointOwner = new Int32Array(pointCount).fill(-1);
  const edgeOwner = new Map<string, number>();
  for (let primitive = 0; primitive < primitiveCount; primitive += 1) {
    const kind = primitiveKind(geometry, primitive);
    if (kind !== "poly") geometryError("connectivity-kind", `primitive ${primitive} is a ${kind}; Connectivity takes polygons`);
    const start = offsets[primitive]!;
    const end = offsets[primitive + 1]!;
    if (by === "point") {
      for (let vertex = start; vertex < end; vertex += 1) {
        const point = vertexPoints[vertex]!;
        if (pointOwner[point] === -1) pointOwner[point] = primitive;
        else join(pointOwner[point]!, primitive);
      }
      continue;
    }
    const count = end - start;
    const edges = closed[primitive] ? count : count - 1;
    for (let index = 0; index < edges; index += 1) {
      const a = vertexPoints[start + index]!;
      const b = vertexPoints[start + ((index + 1) % count)]!;
      if (a === b) continue;
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      const owner = edgeOwner.get(key);
      if (owner === undefined) edgeOwner.set(key, primitive);
      else join(owner, primitive);
    }
  }

  const pieces = new Map<number, number>();
  const numbers = new Int32Array(primitiveCount);
  for (let primitive = 0; primitive < primitiveCount; primitive += 1) {
    const root = find(primitive);
    let piece = pieces.get(root);
    if (piece === undefined) {
      piece = pieces.size;
      pieces.set(root, piece);
    }
    numbers[primitive] = piece;
  }
  return setAttribute(geometry, "primitive", name, { storage: "i32", size: 1, data: numbers });
}
