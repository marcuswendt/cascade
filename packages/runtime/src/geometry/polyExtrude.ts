import type { Geometry } from "@cascade/contracts";

import { geometryError, positionSize } from "./attributes.js";
import { disjointSets } from "./disjointSets.js";
import { faceAreaVector, isFace, positionReader } from "./faces.js";
import { edgeKey } from "./fillHoles.js";
import { primitiveKind, primitivePoints } from "./primitives.js";
import { along, dot, Rebuild, whole } from "./rebuild.js";
import { cross, unit } from "./vectors.js";

export interface PolyExtrudeOptions {
  /** One value per primitive, 1 to extrude it; all of them without. */
  readonly group?: Uint8Array;
  /** Each polygon on its own, or polygons that share an edge as one. */
  readonly divideInto?: "individual" | "connected";
  readonly distance?: number;
  /** Moves the front's outline inwards; below zero, outwards. */
  readonly inset?: number;
  /** Rows of polygons along each side. */
  readonly divisions?: number;
  readonly outputFront?: boolean;
  /** `auto` keeps the back of a piece that is joined to no other polygon. */
  readonly outputBack?: "auto" | "on" | "off";
  readonly outputSide?: boolean;
  /** Primitive groups to make; an empty name makes none. */
  readonly frontGroup?: string;
  readonly backGroup?: string;
  readonly sideGroup?: string;
}

interface Face {
  readonly primitive: number;
  readonly points: readonly number[];
  readonly vertices: readonly number[];
  readonly normal: readonly number[];
}

interface Side {
  readonly face: Face;
  readonly from: number;
  readonly to: number;
  readonly fromVertex: number;
  readonly toVertex: number;
}

/**
 * Push polygons out along their normals and wall in the gap. A piece moves by
 * `distance` measured square to each of its polygons, so a connected corner
 * keeps its angle and a whole closed solid becomes a shell of even thickness.
 *
 * Without a back, an outline extruded on its own would be an open box, and
 * with one, a face pushed out of a solid would leave a wall inside it. `auto`
 * tells the two apart. A piece that keeps its back is turned to face outwards
 * when `distance` is below zero.
 *
 * 2D polygons are extruded towards +Z whichever way they were drawn.
 */
export function polyExtrude(geometry: Geometry, options: PolyExtrudeOptions = {}): Geometry {
  const { group, divideInto = "individual", distance = 1, inset = 0, divisions = 1 } = options;
  const { outputFront = true, outputBack = "auto", outputSide = true } = options;
  if (!Number.isFinite(distance) || !Number.isFinite(inset)) geometryError("extrude-value", "Distance and Inset must be finite");
  if (!Number.isSafeInteger(divisions) || divisions < 1) geometryError("extrude-divisions", `Divisions must be a whole number of at least 1; got ${divisions}`);
  if (distance === 0 && inset === 0) return geometry;
  const { primitiveCount, pointCount, topology } = geometry;
  const position = positionReader(geometry);
  const flat = pointCount > 0 && positionSize(geometry) === 2;
  const result = new Rebuild(geometry, 3);
  result.addSourcePoints();

  const faces: Face[] = [];
  const uses = new Map<string, number[]>();
  for (let primitive = 0; primitive < primitiveCount; primitive += 1) {
    const chosen = !group || group[primitive] === 1;
    const kind = primitiveKind(geometry, primitive);
    if (chosen && !isFace(geometry, primitive))
      geometryError("extrude-kind", kind === "poly"
        ? `primitive ${primitive} is not a closed polygon of three or more points; PolyExtrude takes closed ones`
        : `primitive ${primitive} is a ${kind}; PolyExtrude takes closed polygons, so resample curves first`);
    if (!isFace(geometry, primitive)) continue;
    const points = [...primitivePoints(geometry, primitive)];
    points.forEach((point, index) => {
      const key = edgeKey(point, points[(index + 1) % points.length]!);
      const list = uses.get(key);
      if (list) list.push(primitive);
      else uses.set(key, [primitive]);
    });
    if (!chosen) continue;
    const vertices = points.map((_, index) => topology.offsets[primitive]! + index);
    let normal = unit(faceAreaVector(geometry, primitive, position)) ?? geometryError("extrude-flat", `primitive ${primitive} has no area, so it has no way to go; run Clean first`);
    if (flat && normal[2]! < 0) {
      points.reverse();
      vertices.reverse();
      normal = [0, 0, 1];
    }
    faces.push({ primitive, points, vertices, normal });
  }
  if (faces.length === 0) return geometry;

  const pieces = new Map<number, Face[]>();
  const joined = disjointSets(primitiveCount);
  const extruded = new Set(faces.map(({ primitive }) => primitive));
  if (divideInto === "connected")
    for (const list of uses.values()) {
      const inPiece = list.filter((primitive) => extruded.has(primitive));
      for (const primitive of inPiece) joined.join(inPiece[0]!, primitive);
    }
  for (const face of faces) {
    const piece = pieces.get(joined.find(face.primitive));
    if (piece) piece.push(face);
    else pieces.set(joined.find(face.primitive), [face]);
  }

  const { frontGroup, backGroup, sideGroup } = options;
  for (const name of [frontGroup, backGroup, sideGroup]) if (name) result.group(name);
  for (let primitive = 0; primitive < primitiveCount; primitive += 1)
    if (!extruded.has(primitive)) {
      const points = [...primitivePoints(geometry, primitive)];
      result.addPrimitive(primitive, points, points.map((_, index) => whole(topology.offsets[primitive]! + index)));
    }

  for (const piece of pieces.values()) {
    const members = new Set(piece.map(({ primitive }) => primitive));
    const inPiece = (a: number, b: number): number => uses.get(edgeKey(a, b))!.filter((primitive) => members.has(primitive)).length;
    const sides: Side[] = [];
    for (const face of piece)
      face.points.forEach((from, index) => {
        const next = (index + 1) % face.points.length;
        const to = face.points[next]!;
        if (from !== to && inPiece(from, to) === 1)
          sides.push({ face, from, to, fromVertex: face.vertices[index]!, toVertex: face.vertices[next]! });
      });
    const alone = sides.every(({ from, to }) => uses.get(edgeKey(from, to))!.length === 1);
    const back = outputBack === "on" || (outputBack === "auto" && alone);
    const turned = back && alone && distance < 0;
    const offsets = offsetsOf(piece, sides, distance, inset, (point) => result.at(point));

    const layers = new Map<number, number[]>();
    const layer = (point: number, step: number): number => {
      if (step === 0) return point;
      let made = layers.get(point);
      if (!made)
        layers.set(point, (made = Array.from({ length: divisions }, (_, index) =>
          result.addPoint(along(result.at(point), offsets.get(point)!, (index + 1) / divisions), whole(point)))));
      return made[step - 1]!;
    };
    const add = (primitive: number, points: number[], vertices: readonly number[], reversed: boolean, name?: string): void => {
      const blends = vertices.map(whole);
      if (reversed !== turned) {
        points.reverse();
        blends.reverse();
      }
      result.addPrimitive(primitive, points, blends, name);
    };
    for (const { primitive, points, vertices } of piece) {
      if (outputFront) add(primitive, points.map((point) => layer(point, divisions)), vertices, false, frontGroup);
      if (back) add(primitive, [...points], vertices, true, backGroup);
    }
    if (outputSide)
      for (const { face, from, to, fromVertex, toVertex } of sides)
        for (let step = 0; step < divisions; step += 1)
          add(face.primitive, [layer(from, step), layer(to, step), layer(to, step + 1), layer(from, step + 1)], [fromVertex, toVertex, toVertex, fromVertex], false, sideGroup);
  }
  return result.build(["N"]);
}

/** A corner sharper than this ratio is cut short rather than sent far away. */
const MITER_LIMIT = 10;

/** How far each point of a piece moves. */
function offsetsOf(
  piece: readonly Face[],
  sides: readonly Side[],
  distance: number,
  inset: number,
  at: (point: number) => number[],
): Map<number, number[]> {
  const around = new Map<number, { sum: number[]; normals: (readonly number[])[] }>();
  for (const { points, normal } of piece)
    points.forEach((point, index) => {
      const place = at(point);
      const before = unit(along(at(points[(index + points.length - 1) % points.length]!), place, -1));
      const after = unit(along(at(points[(index + 1) % points.length]!), place, -1));
      const angle = before && after ? Math.acos(Math.max(-1, Math.min(1, dot(before, after)))) : 0;
      const entry = around.get(point) ?? { sum: [0, 0, 0], normals: [] };
      entry.sum = along(entry.sum, normal, angle);
      entry.normals.push(normal);
      around.set(point, entry);
    });
  const offsets = new Map<number, number[]>();
  for (const [point, { sum, normals }] of around) {
    const mean = unit(sum) ?? [...normals[0]!];
    // Square to the polygons, not along the mean, is what `distance` measures.
    const lean = normals.reduce((total, normal) => total + dot(mean, normal), 0) / normals.length;
    offsets.set(point, mean.map((value) => (value * distance) / Math.max(lean, 1 / MITER_LIMIT)));
  }
  if (inset === 0) return offsets;

  const inwards = new Map<number, { first?: number[]; second?: number[] }>();
  for (const { face, from, to } of sides) {
    const edge = unit(along(at(to), at(from), -1)) ?? geometryError("extrude-flat", `primitive ${face.primitive} has two corners in one place; run Fuse and Clean first`);
    const inward = cross(face.normal, edge);
    inwards.set(from, { ...inwards.get(from), second: inward });
    inwards.set(to, { ...inwards.get(to), first: inward });
  }
  for (const [point, { first, second }] of inwards) {
    const a = first ?? second!;
    const b = second ?? first!;
    const miter = along(a, b, 1);
    offsets.set(point, along(offsets.get(point)!, miter, inset / Math.max(1 + dot(a, b), 2 / MITER_LIMIT ** 2)));
  }
  // An edge that comes out backwards means the outline has passed through itself.
  for (const { face, from, to } of sides) {
    const edge = along(at(to), at(from), -1);
    const moved = along(along(edge, offsets.get(to)!, 1), offsets.get(from)!, -1);
    const flat = along(moved, face.normal, -dot(moved, face.normal));
    if (dot(edge, flat) <= 0)
      geometryError("extrude-inset", `an inset of ${inset} is too large for primitive ${face.primitive}: its outline would pass through itself`);
  }
  return offsets;
}
