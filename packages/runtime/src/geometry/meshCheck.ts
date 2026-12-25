import type { Geometry } from "@cascade/contracts";

import { geometryError } from "./attributes.js";
import { faceAreaVector, isFace, positionReader } from "./faces.js";

/**
 * Is this geometry a solid, and if not, what is wrong and where?
 *
 * The one analysis behind the Mesh Check node and behind every operation that
 * needs a solid: `analyseMesh` reports, `requireSolid` refuses. Neither repairs.
 */

export type MeshProblemKind =
  | "no-faces"
  | "not-a-face"
  | "degenerate-face"
  | "open-edge"
  | "flipped-face"
  | "non-manifold-edge"
  | "inside-out"
  | "flat";

export interface MeshProblemPlace {
  readonly primitives: readonly number[];
  /** The edge's two points, or empty when the problem is a whole face or part. */
  readonly points: readonly number[];
  readonly position: readonly [number, number, number];
}

export interface MeshProblem {
  readonly kind: MeshProblemKind;
  readonly count: number;
  readonly message: string;
  /** The first few places, in primitive or point order. */
  readonly places: readonly MeshProblemPlace[];
}

export interface MeshBounds {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

/** Faces joined edge to edge: one shell. */
export interface MeshPart {
  readonly faces: number;
  readonly closed: boolean;
  /** Signed: negative for a cavity or an inside-out part. Null when open. */
  readonly volume: number | null;
  readonly bounds: MeshBounds;
  /** Wound inwards inside another part, so it is a hollow and not a mistake. */
  readonly cavity: boolean;
}

export type MeshWinding = "outward" | "inward" | "mixed" | "unknown";

export interface MeshAnalysis {
  /** Closed, manifold and wound outwards, with a volume: fit for a boolean. */
  readonly solid: boolean;
  readonly closed: boolean;
  readonly manifold: boolean;
  /** `unknown` for an open mesh, which has no outside. */
  readonly winding: MeshWinding;
  readonly faceCount: number;
  readonly openEdges: number;
  readonly nonManifoldEdges: number;
  readonly area: number;
  /** Null unless the mesh is closed and consistently wound. */
  readonly volume: number | null;
  /** Of every point, used by a face or not. Null without points. */
  readonly bounds: MeshBounds | null;
  readonly parts: readonly MeshPart[];
  /** Index into `parts` per primitive, or -1 when it is not a face. */
  readonly partOfPrimitive: Int32Array;
  readonly problems: readonly MeshProblem[];
}

const PLACES = 8;

type Point3 = [number, number, number];
interface MutableBounds {
  min: Point3;
  max: Point3;
}

const emptyBounds = (): MutableBounds => ({
  min: [Infinity, Infinity, Infinity],
  max: [-Infinity, -Infinity, -Infinity],
});

export function analyseMesh(geometry: Geometry): MeshAnalysis {
  const { vertexPoints, offsets } = geometry.topology;
  const { pointCount, primitiveCount, vertexCount } = geometry;
  const position = positionReader(geometry);
  const at = (point: number): Point3 => [
    position(point, 0),
    position(point, 1),
    position(point, 2),
  ];
  const found = new Map<
    MeshProblemKind,
    { count: number; places: MeshProblemPlace[] }
  >();
  const note = (kind: MeshProblemKind, place: () => MeshProblemPlace): void => {
    const entry = found.get(kind) ?? { count: 0, places: [] };
    entry.count += 1;
    if (entry.places.length < PLACES) entry.places.push(place());
    found.set(kind, entry);
  };
  const primitivePlace = (primitive: number): MeshProblemPlace => {
    const start = offsets[primitive]!;
    return {
      primitives: [primitive],
      points: [],
      position:
        start < offsets[primitive + 1]! ? at(vertexPoints[start]!) : [0, 0, 0],
    };
  };

  // Half-edges, bucketed by their lower point number, so each edge's uses are
  // found inside one short bucket instead of through a map of every edge.
  const primitiveOfVertex = new Int32Array(vertexCount).fill(-1);
  const nextPoint = new Int32Array(vertexCount);
  const bucketStart = new Int32Array(pointCount + 1);
  let faceCount = 0;
  for (let primitive = 0; primitive < primitiveCount; primitive += 1) {
    if (!isFace(geometry, primitive)) {
      note("not-a-face", () => primitivePlace(primitive));
      continue;
    }
    faceCount += 1;
    const start = offsets[primitive]!;
    const end = offsets[primitive + 1]!;
    let degenerate = false;
    for (let vertex = start; vertex < end; vertex += 1) {
      const from = vertexPoints[vertex]!;
      const to = vertexPoints[vertex + 1 < end ? vertex + 1 : start]!;
      nextPoint[vertex] = to;
      if (from === to) {
        degenerate = true;
        continue;
      }
      primitiveOfVertex[vertex] = primitive;
      bucketStart[Math.min(from, to) + 1]! += 1;
    }
    if (degenerate) note("degenerate-face", () => primitivePlace(primitive));
  }
  for (let point = 0; point < pointCount; point += 1)
    bucketStart[point + 1]! += bucketStart[point]!;
  const cursor = bucketStart.slice();
  const halfEdges = new Int32Array(bucketStart[pointCount]!);
  for (let vertex = 0; vertex < vertexCount; vertex += 1)
    if (primitiveOfVertex[vertex]! >= 0) {
      const low = Math.min(vertexPoints[vertex]!, nextPoint[vertex]!);
      halfEdges[cursor[low]!++] = vertex;
    }

  const parent = Int32Array.from({ length: primitiveCount }, (_, i) => i);
  const root = (primitive: number): number => {
    let node = primitive;
    while (parent[node] !== node) {
      parent[node] = parent[parent[node]!]!;
      node = parent[node]!;
    }
    return node;
  };

  const openPrimitives = new Set<number>();
  const flippedPrimitives = new Set<number>();
  const open: [number, number][] = [];
  const high = (vertex: number): number =>
    Math.max(vertexPoints[vertex]!, nextPoint[vertex]!);
  for (let low = 0; low < pointCount; low += 1) {
    const bucket = halfEdges
      .subarray(bucketStart[low]!, bucketStart[low + 1]!)
      .sort((a, b) => high(a) - high(b) || a - b);
    for (let index = 0; index < bucket.length; ) {
      const to = high(bucket[index]!);
      const uses: number[] = [];
      let forward = 0;
      while (index < bucket.length && high(bucket[index]!) === to) {
        const vertex = bucket[index++]!;
        uses.push(primitiveOfVertex[vertex]!);
        if (vertexPoints[vertex] === low) forward += 1;
      }
      for (const primitive of uses) {
        const a = root(primitive);
        const b = root(uses[0]!);
        parent[Math.max(a, b)] = Math.min(a, b);
      }
      if (uses.length === 2 && forward === 1) continue;
      const place = (): MeshProblemPlace => {
        const a = at(low);
        const b = at(to);
        return {
          primitives: [...new Set(uses)],
          points: [low, to],
          position: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2],
        };
      };
      if (uses.length === 1) {
        note("open-edge", place);
        openPrimitives.add(uses[0]!);
        open.push([low, to]);
      } else if (uses.length > 2) {
        note("non-manifold-edge", place);
        if (forward * 2 !== uses.length) flippedPrimitives.add(uses[0]!);
      } else {
        note("flipped-face", place);
        flippedPrimitives.add(uses[0]!);
      }
    }
  }

  // Parts, their bounds and signed volumes. Volumes are taken about the
  // model's own middle, so a solid far from the origin keeps its digits.
  const whole = emptyBounds();
  for (let point = 0; point < pointCount; point += 1) grow(whole, at(point));
  const middle = [0, 1, 2].map((axis) =>
    pointCount ? (whole.min[axis]! + whole.max[axis]!) / 2 : 0,
  ) as Point3;
  const partOfPrimitive = new Int32Array(primitiveCount).fill(-1);
  const parts: {
    faces: number;
    first: number;
    closed: boolean;
    consistent: boolean;
    signed: number;
    bounds: MutableBounds;
    cavity: boolean;
  }[] = [];
  let area = 0;
  for (let primitive = 0; primitive < primitiveCount; primitive += 1) {
    if (!isFace(geometry, primitive)) continue;
    // A root is the lowest primitive of its part, so it always comes first.
    const lead = root(primitive);
    if (lead === primitive) {
      partOfPrimitive[primitive] = parts.length;
      parts.push({
        faces: 0,
        first: primitive,
        closed: true,
        consistent: true,
        signed: 0,
        bounds: emptyBounds(),
        cavity: false,
      });
    }
    const index = partOfPrimitive[lead]!;
    partOfPrimitive[primitive] = index;
    const part = parts[index]!;
    part.faces += 1;
    if (openPrimitives.has(primitive)) part.closed = false;
    if (flippedPrimitives.has(primitive)) part.consistent = false;
    const vector = faceAreaVector(geometry, primitive, position);
    area += Math.hypot(...vector);
    forEachTriangle(geometry, primitive, at, (a, b, c) => {
      part.signed += determinant(
        subtract(a, middle),
        subtract(b, middle),
        subtract(c, middle),
      ) / 6;
    });
    for (let v = offsets[primitive]!; v < offsets[primitive + 1]!; v += 1)
      grow(part.bounds, at(vertexPoints[v]!));
  }

  let insideOut = 0;
  parts.forEach((part, index) => {
    if (!part.closed || !part.consistent) return;
    const size = Math.max(
      ...[0, 1, 2].map((axis) => part.bounds.max[axis]! - part.bounds.min[axis]!),
    );
    if (Math.abs(part.signed) <= 1e-12 * size ** 3) {
      note("flat", () => primitivePlace(part.first));
      return;
    }
    if (part.signed > 0) return;
    const inside = middleOfFace(geometry, part.first, at);
    const candidates = parts.map(
      (other, otherIndex) =>
        otherIndex !== index &&
        other.closed &&
        other.consistent &&
        contains(other.bounds, inside),
    );
    part.cavity = windingNumber(geometry, partOfPrimitive, candidates, at, inside) > 0.5;
    if (!part.cavity) {
      insideOut += 1;
      note("inside-out", () => primitivePlace(part.first));
    }
  });

  if (faceCount === 0)
    found.set("no-faces", { count: 1, places: [] });
  const openEdges = found.get("open-edge")?.count ?? 0;
  const nonManifoldEdges = found.get("non-manifold-edge")?.count ?? 0;
  const closed = faceCount > 0 && openEdges === 0;
  const consistent = flippedPrimitives.size === 0;
  const outer = parts.filter((part) => !part.cavity).length;
  const winding: MeshWinding = !closed
    ? "unknown"
    : !consistent
      ? "mixed"
      : insideOut === 0
        ? "outward"
        : insideOut === outer
          ? "inward"
          : "mixed";
  const problems = [...found].map(([kind, entry]) => ({
    kind,
    count: entry.count,
    places: entry.places,
    message: describe(kind, entry, () => unsharedEdges(open, at)),
  }));

  return {
    solid: problems.length === 0,
    closed,
    manifold: nonManifoldEdges === 0,
    winding,
    faceCount,
    openEdges,
    nonManifoldEdges,
    area,
    volume:
      closed && consistent
        ? parts.reduce((sum, part) => sum + part.signed, 0)
        : null,
    bounds: pointCount ? whole : null,
    parts: parts.map((part) => ({
      faces: part.faces,
      closed: part.closed,
      volume: part.closed && part.consistent ? part.signed : null,
      bounds: part.bounds,
      cavity: part.cavity,
    })),
    partOfPrimitive,
    problems,
  };
}

/** The analysis, or an error that says what is wrong with `what` and where. */
export function requireSolid(geometry: Geometry, what: string): MeshAnalysis {
  const analysis = analyseMesh(geometry);
  if (!analysis.solid)
    geometryError(
      "not-solid",
      `${what} is not a closed solid. ${analysis.problems.map((problem) => problem.message).join(" ")}`,
    );
  return analysis;
}

function describe(
  kind: MeshProblemKind,
  { count, places }: { count: number; places: readonly MeshProblemPlace[] },
  unshared: () => number,
): string {
  const place = places[0];
  const many = (one: string, more = `${one}s`): string =>
    `${count} ${count === 1 ? one : more}`;
  const near = place
    ? `near (${place.position.map((value) => Number(value.toPrecision(6))).join(", ")})`
    : "";
  const edge = place?.points.length
    ? `First: points ${place.points.join(" and ")}, primitive ${place.primitives.join(", ")}, ${near}.`
    : `First: primitive ${place?.primitives[0]}, ${near}.`;
  switch (kind) {
    case "no-faces":
      return "There are no faces: a solid is made of closed polygons.";
    case "not-a-face":
      return `${many("primitive is", "primitives are")} not a closed polygon of three or more points. ${edge}`;
    case "degenerate-face":
      return `${many("face repeats", "faces repeat")} a point along an edge. ${edge}`;
    case "open-edge": {
      const split = unshared();
      return `${many("open edge")}: a face is missing or the surface stops there. ${edge}${
        split > 0
          ? ` ${split} of them lie exactly on another open edge, so those faces touch without sharing points.`
          : ""
      }`;
    }
    case "flipped-face":
      return `${many("edge joins", "edges join")} two faces wound in opposite directions, so one of each pair is flipped. ${edge}`;
    case "non-manifold-edge":
      return `${many("edge is", "edges are")} shared by more than two faces. ${edge}`;
    case "inside-out":
      return `${many("part is", "parts are")} inside out: the faces are wound inwards. ${edge}`;
    case "flat":
      return `${many("part is", "parts are")} closed but flat, with no volume. ${edge}`;
  }
}

/** Open edges whose two ends sit exactly where another open edge's do. */
function unsharedEdges(
  open: readonly (readonly [number, number])[],
  at: (point: number) => Point3,
): number {
  const keys = open.map(([a, b]) =>
    [at(a).join(), at(b).join()].sort().join("|"),
  );
  const uses = new Map<string, number>();
  for (const key of keys) uses.set(key, (uses.get(key) ?? 0) + 1);
  return keys.filter((key) => uses.get(key)! > 1).length;
}

function grow(bounds: MutableBounds, point: Point3): void {
  for (let axis = 0; axis < 3; axis += 1) {
    if (point[axis]! < bounds.min[axis]!) bounds.min[axis] = point[axis]!;
    if (point[axis]! > bounds.max[axis]!) bounds.max[axis] = point[axis]!;
  }
}

function contains(bounds: MeshBounds, point: Point3): boolean {
  return point.every(
    (value, axis) => value >= bounds.min[axis]! && value <= bounds.max[axis]!,
  );
}

function subtract(a: Point3, b: Point3): Point3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function determinant(a: Point3, b: Point3, c: Point3): number {
  return (
    a[0] * (b[1] * c[2] - b[2] * c[1]) +
    a[1] * (b[2] * c[0] - b[0] * c[2]) +
    a[2] * (b[0] * c[1] - b[1] * c[0])
  );
}

function forEachTriangle(
  geometry: Geometry,
  primitive: number,
  at: (point: number) => Point3,
  visit: (a: Point3, b: Point3, c: Point3) => void,
): void {
  const { vertexPoints, offsets } = geometry.topology;
  const start = offsets[primitive]!;
  const origin = at(vertexPoints[start]!);
  let previous = at(vertexPoints[start + 1]!);
  for (let vertex = start + 2; vertex < offsets[primitive + 1]!; vertex += 1) {
    const next = at(vertexPoints[vertex]!);
    visit(origin, previous, next);
    previous = next;
  }
}

function middleOfFace(
  geometry: Geometry,
  primitive: number,
  at: (point: number) => Point3,
): Point3 {
  const { vertexPoints, offsets } = geometry.topology;
  const start = offsets[primitive]!;
  const end = offsets[primitive + 1]!;
  const sum: Point3 = [0, 0, 0];
  for (let vertex = start; vertex < end; vertex += 1)
    at(vertexPoints[vertex]!).forEach((value, axis) => {
      sum[axis]! += value / (end - start);
    });
  return sum;
}

/** How many times the chosen parts wrap a point, by solid angle. */
export function windingNumber(
  geometry: Geometry,
  partOfPrimitive: Int32Array,
  chosen: readonly boolean[],
  at: (point: number) => Point3,
  point: Point3,
): number {
  if (!chosen.includes(true)) return 0;
  let angle = 0;
  partOfPrimitive.forEach((part, primitive) => {
    if (part < 0 || !chosen[part]) return;
    forEachTriangle(geometry, primitive, at, (p, q, r) => {
      const a = subtract(p, point);
      const b = subtract(q, point);
      const c = subtract(r, point);
      const la = Math.hypot(...a);
      const lb = Math.hypot(...b);
      const lc = Math.hypot(...c);
      const dot = (u: Point3, v: Point3): number =>
        u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
      angle +=
        2 *
        Math.atan2(
          determinant(a, b, c),
          la * lb * lc + dot(a, b) * lc + dot(b, c) * la + dot(c, a) * lb,
        );
    });
  });
  return angle / (4 * Math.PI);
}
