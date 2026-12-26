import {
  createGeometry,
  isStringAttribute,
  type AttributeSet,
  type Geometry,
  type StringAttribute,
} from "@cascade/contracts";

import { geometryError, hasAttribute, readAttribute } from "./attributes.js";
import { connectedPieces, type ConnectivityBy } from "./connectivity.js";
import { gather, gatherAttributes, gatherGroups } from "./delete.js";
import { mergeGeometries } from "./merge.js";
import { gatherVolumes, volumeReader } from "./volumes.js";

export type PieceKind = "connected" | "attribute" | "primitive";

export interface PieceOptions {
  readonly kind: PieceKind;
  /** For `connected`: joined by a shared point (the default) or only by a shared edge. */
  readonly by?: ConnectivityBy;
  /** For `attribute`: elements with the same value are one piece. */
  readonly attribute?: string;
}

/** The piece of each primitive, and of each point no primitive uses. -1 is no piece. */
interface PieceNumbers {
  readonly primitives: Int32Array;
  readonly loosePoints: Int32Array;
  readonly count: number;
}

/**
 * Split geometry into pieces, numbered by first appearance: primitives first,
 * then points no primitive uses. Each piece keeps the order, attributes, groups
 * and detail of the whole. A point that two pieces use is copied into both.
 *
 * - `connected`: primitives joined by a point or an edge, curves included. Each
 *   loose point is its own piece.
 * - `attribute`: one piece per value, read from primitives, or from points when
 *   primitives don't have it. By a point attribute, a primitive whose points
 *   differ goes with its first point's value, and a loose point with its own. By
 *   a primitive attribute, loose points have no value and are left out.
 * - `primitive`: one piece per primitive. Loose points are left out.
 *
 * Time grows with the geometry, not with the geometry times the pieces.
 */
export function splitPieces(geometry: Geometry, options: PieceOptions): readonly Geometry[] {
  const { pointCount, vertexCount, primitiveCount, topology } = geometry;
  if (pointCount === 0 && primitiveCount === 0) return [];
  const { vertexPoints, offsets } = topology;
  const pieces = numberPieces(geometry, options);

  const primitivesOf = Array.from({ length: pieces.count }, (): number[] => []);
  const pointsOf = Array.from({ length: pieces.count }, (): number[] => []);
  pieces.primitives.forEach((piece, primitive) => primitivesOf[piece]!.push(primitive));
  pieces.loosePoints.forEach((piece, point) => { if (piece !== -1) pointsOf[piece]!.push(point); });

  // Shared by every piece: a point's entry counts only while `lastPiece` names the piece being built.
  const lastPiece = new Int32Array(pointCount).fill(-1);
  const renumbered = new Int32Array(pointCount);
  const volumeOf = volumeReader(geometry);
  return primitivesOf.map((primitives, piece) => {
    const vertices: number[] = [];
    const used = pointsOf[piece]!;
    const newOffsets = new Int32Array(primitives.length + 1);
    primitives.forEach((primitive, index) => {
      for (let vertex = offsets[primitive]!; vertex < offsets[primitive + 1]!; vertex += 1) {
        const point = vertexPoints[vertex]!;
        vertices.push(vertex);
        if (lastPiece[point] !== piece) used.push(point);
        lastPiece[point] = piece;
      }
      newOffsets[index + 1] = vertices.length;
    });
    const points = Int32Array.from(used).sort();
    points.forEach((point, index) => { renumbered[point] = index; });
    return createGeometry({
      pointCount: points.length,
      point: trimTables(gatherAttributes(geometry.point, points, pointCount)),
      vertex: trimTables(gatherAttributes(geometry.vertex, vertices, vertexCount)),
      primitive: trimTables(gatherAttributes(geometry.primitive, primitives, primitiveCount)),
      detail: geometry.detail,
      topology: {
        vertexPoints: Int32Array.from(vertices, (vertex) => renumbered[vertexPoints[vertex]!]!),
        offsets: newOffsets,
        kinds: gather(topology.kinds, primitives, 1),
        closed: gather(topology.closed, primitives, 1),
      },
      pointGroups: gatherGroups(geometry.pointGroups, points, {}),
      primitiveGroups: gatherGroups(geometry.primitiveGroups, primitives, {}),
      volumes: gatherVolumes(volumeOf, primitives),
    });
  });
}

/**
 * Put pieces back together, in order. With no pieces left, the result is empty
 * but keeps the attribute names, groups and detail of `source`, the geometry
 * that was split, so later nodes still find them.
 */
export function mergePieces(pieces: readonly Geometry[], source: Geometry): Geometry {
  if (pieces.length) return mergeGeometries(pieces);
  return createGeometry({
    pointCount: 0,
    point: trimTables(gatherAttributes(source.point, [], source.pointCount)),
    vertex: trimTables(gatherAttributes(source.vertex, [], source.vertexCount)),
    primitive: trimTables(gatherAttributes(source.primitive, [], source.primitiveCount)),
    detail: source.detail,
    pointGroups: gatherGroups(source.pointGroups, [], {}),
    primitiveGroups: gatherGroups(source.primitiveGroups, [], {}),
  });
}

function numberPieces(geometry: Geometry, { kind, by = "point", attribute = "" }: PieceOptions): PieceNumbers {
  const { pointCount, primitiveCount, topology } = geometry;
  const loosePoints = new Int32Array(pointCount).fill(-1);
  if (kind === "primitive")
    return { primitives: Int32Array.from({ length: primitiveCount }, (_, primitive) => primitive), loosePoints, count: primitiveCount };

  const used = new Uint8Array(pointCount);
  for (const point of topology.vertexPoints) used[point] = 1;
  if (kind === "connected") {
    const primitives = connectedPieces(geometry, by);
    let count = primitives.reduce((most, piece) => Math.max(most, piece + 1), 0);
    for (let point = 0; point < pointCount; point += 1) if (!used[point]) loosePoints[point] = count++;
    return { primitives, loosePoints, count };
  }

  const onPrimitives = hasAttribute(geometry, "primitive", attribute);
  if (!onPrimitives && !hasAttribute(geometry, "point", attribute))
    geometryError("piece-attribute", `no primitive or point attribute is named "${attribute}"`);
  const values = geometry[onPrimitives ? "primitive" : "point"][attribute]!;
  const numbers = new Map<unknown, number>();
  const pieceOf = (element: number | undefined): number => {
    const value = element === undefined ? undefined : readAttribute(values, element);
    const key = Array.isArray(value) ? value.join() : value;
    let piece = numbers.get(key);
    if (piece === undefined) numbers.set(key, piece = numbers.size);
    return piece;
  };
  const primitives = new Int32Array(primitiveCount);
  for (let primitive = 0; primitive < primitiveCount; primitive += 1) {
    const start = topology.offsets[primitive]!;
    // A primitive without corners has no first point: such primitives are a piece of their own.
    const firstPoint = start < topology.offsets[primitive + 1]! ? topology.vertexPoints[start] : undefined;
    primitives[primitive] = pieceOf(onPrimitives ? primitive : firstPoint);
  }
  if (!onPrimitives)
    for (let point = 0; point < pointCount; point += 1) if (!used[point]) loosePoints[point] = pieceOf(point);
  return { primitives, loosePoints, count: numbers.size };
}

/**
 * Drop the strings a piece no longer uses. Every geometry checks its whole
 * table, so a thousand pieces sharing a thousand names would check a million.
 */
function trimTables(set: AttributeSet): AttributeSet {
  return Object.fromEntries(Object.entries(set).map(([name, attribute]) =>
    [name, isStringAttribute(attribute) && attribute.table.length > attribute.data.length ? trimTable(attribute) : attribute]));
}

function trimTable(attribute: StringAttribute): StringAttribute {
  const slots = new Map<number, number>();
  const data = attribute.data.map((slot) => {
    if (slot < 0) return slot;
    if (!slots.has(slot)) slots.set(slot, slots.size);
    return slots.get(slot)!;
  });
  return { ...attribute, data, table: Array.from(slots.keys(), (slot) => attribute.table[slot]!) };
}
