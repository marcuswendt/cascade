import { attributeArrayFrom, createGeometry, isStringAttribute, PRIMITIVE_KINDS, type AnyAttribute, type AttributeSet, type Geometry, type Groups } from "@cascade/contracts";

import { geometryError } from "./attributes.js";
import { interpolate } from "./blend.js";
import { isFace } from "./faces.js";
import { primitiveKind } from "./primitives.js";

export interface SubdivideOptions {
  /** Catmull-Clark rounds the shape; bilinear only adds points. */
  readonly algorithm?: "catmull-clark" | "bilinear";
  /** How many times each face is split in four. */
  readonly depth?: number;
  /** How many of those steps keep a creased edge sharp; a fraction softens the last. */
  readonly creaseWeight?: number;
  /** A point mask: an edge is creased when both its ends are in it. Without one, every edge is. */
  readonly creasePoints?: Uint8Array;
}

/** Past this a wrong depth would only hang the machine. */
const MOST_VERTICES = 16_000_000;

/**
 * Split every face into quads, one per corner, and smooth by Catmull-Clark.
 * A border and an edge of three or more faces smooth along themselves, and a
 * polyline smooths with its ends held. Points keep their numbers; new ones
 * follow, first on edges, then in faces. Point attributes smooth with `P`,
 * vertex attributes are only interpolated, so a seam in `uv` stays one.
 */
export function subdivideGeometry(geometry: Geometry, options: SubdivideOptions = {}): Geometry {
  const { algorithm = "catmull-clark", depth = 1, creaseWeight = 0, creasePoints } = options;
  if (!Number.isSafeInteger(depth) || depth < 0) geometryError("subdivide-depth", `Depth must be a whole number of at least 0; got ${depth}`);
  if (Number.isNaN(creaseWeight)) geometryError("subdivide-crease", "Crease Weight must be a number");
  for (let primitive = 0; primitive < geometry.primitiveCount; primitive += 1) {
    const kind = primitiveKind(geometry, primitive);
    if (kind !== "poly") geometryError("subdivide-kind", `primitive ${primitive} is a ${kind}; Subdivide takes polygons and polylines, so resample curves first`);
  }
  if (geometry.vertexCount * 4 ** depth > MOST_VERTICES)
    geometryError("subdivide-depth", `Depth ${depth} would make about ${Math.round((geometry.vertexCount * 4 ** depth) / 1e6)} million vertices; use a lower one`);

  let level = geometry;
  let sharpness = (a: number, b: number): number => (!creasePoints || (creasePoints[a] && creasePoints[b]) ? Math.max(0, creaseWeight) : 0);
  for (let step = 0; step < depth; step += 1) {
    const split = splitOnce(level, algorithm === "bilinear", sharpness);
    level = split.geometry;
    const { creases } = split;
    sharpness = (a, b) => creases.get(Math.min(a, b) * level.pointCount + Math.max(a, b)) ?? 0;
  }
  return level;
}

function splitOnce(geometry: Geometry, bilinear: boolean, sharpness: (a: number, b: number) => number): { geometry: Geometry; creases: Map<number, number> } {
  const { pointCount, vertexCount, primitiveCount, topology } = geometry;
  const { vertexPoints, offsets, closed } = topology;
  const face = Array.from({ length: primitiveCount }, (_, primitive) => isFace(geometry, primitive));

  // Edges, numbered as they are met. `edgeOf` is the edge from a vertex to the next.
  const numbers = new Map<number, number>();
  const ends: number[] = [];
  const faces: number[] = [];
  const edgeOf = new Int32Array(vertexCount).fill(-1);
  const nextOf = new Int32Array(vertexCount);
  for (let primitive = 0; primitive < primitiveCount; primitive += 1) {
    const [start, end] = [offsets[primitive]!, offsets[primitive + 1]!];
    for (let vertex = start; vertex < end; vertex += 1) {
      if (vertex === end - 1 && !face[primitive]) continue;
      const next = (nextOf[vertex] = vertex === end - 1 ? start : vertex + 1);
      const [a, b] = [vertexPoints[vertex]!, vertexPoints[next]!];
      const key = Math.min(a, b) * pointCount + Math.max(a, b);
      let edge = numbers.get(key);
      if (edge === undefined) {
        numbers.set(key, (edge = faces.length));
        ends.push(a, b);
        faces.push(0);
      }
      edgeOf[vertex] = edge;
      if (face[primitive]) faces[edge]! += 1;
    }
  }
  const edgeCount = faces.length;
  // Two faces make a smooth edge; a border, a curve and a seam of three do not.
  const sharp = Float64Array.from(faces, (count, edge) => (count === 2 ? sharpness(ends[edge * 2]!, ends[edge * 2 + 1]!) : Infinity));

  // What each new vertex is made of: one corner, the two ends of an edge, or a whole face.
  const newPoints: number[] = [];
  const from: number[] = [];
  const to: number[] = [];
  const newOffsets = [0];
  const primitives: number[] = [];
  const centreOf = new Int32Array(primitiveCount).fill(-1);
  const faceList: number[] = [];
  const add = (point: number, first: number, last: number): void => {
    newPoints.push(point);
    from.push(first);
    to.push(last);
  };
  const addEdge = (vertex: number): void => add(pointCount + edgeOf[vertex]!, vertex, nextOf[vertex]!);
  for (let primitive = 0; primitive < primitiveCount; primitive += 1) {
    const [start, end] = [offsets[primitive]!, offsets[primitive + 1]!];
    if (face[primitive]) {
      const centre = (centreOf[primitive] = pointCount + edgeCount + faceList.push(primitive) - 1);
      for (let vertex = start; vertex < end; vertex += 1) {
        add(vertexPoints[vertex]!, vertex, vertex);
        addEdge(vertex);
        add(centre, -1 - primitive, 0);
        addEdge(vertex === start ? end - 1 : vertex - 1);
        newOffsets.push(newPoints.length);
        primitives.push(primitive);
      }
    } else {
      for (let vertex = start; vertex < end; vertex += 1) {
        add(vertexPoints[vertex]!, vertex, vertex);
        if (vertex < end - 1) addEdge(vertex);
      }
      newOffsets.push(newPoints.length);
      primitives.push(primitive);
    }
  }

  const total = pointCount + edgeCount + faceList.length;
  /** Averages: the corner itself, the middle of an edge, the middle of a face. */
  const spread = (data: ArrayLike<number>, size: number): Float64Array => {
    const out = new Float64Array(total * size);
    for (let index = 0; index < pointCount * size; index += 1) out[index] = data[index]!;
    for (let edge = 0; edge < edgeCount; edge += 1)
      for (let part = 0; part < size; part += 1)
        out[(pointCount + edge) * size + part] = (data[ends[edge * 2]! * size + part]! + data[ends[edge * 2 + 1]! * size + part]!) / 2;
    faceList.forEach((primitive, index) => {
      const [start, end] = [offsets[primitive]!, offsets[primitive + 1]!];
      for (let part = 0; part < size; part += 1) {
        let sum = 0;
        for (let vertex = start; vertex < end; vertex += 1) sum += data[vertexPoints[vertex]! * size + part]!;
        out[(pointCount + edgeCount + index) * size + part] = sum / (end - start);
      }
    });
    return out;
  };

  // How many faces and hard edges meet at each point. A curve that touches a surface does not hold it.
  const around = new Int32Array(pointCount);
  const hard = new Int32Array(pointCount);
  const hardness = new Float64Array(pointCount);
  for (let vertex = 0; vertex < vertexCount; vertex += 1) if (edgeOf[vertex]! >= 0 && faces[edgeOf[vertex]!]! > 0) around[vertexPoints[vertex]!]! += 1;
  const shapes = (edge: number, point: number): boolean => sharp[edge]! > 0 && (faces[edge]! > 0 || around[point] === 0);
  for (let edge = 0; edge < edgeCount; edge += 1)
    for (const point of [ends[edge * 2]!, ends[edge * 2 + 1]!])
      if (shapes(edge, point)) {
        hard[point]! += 1;
        hardness[point]! += sharp[edge]!;
      }

  const smooth = (data: ArrayLike<number>, size: number): Float64Array => {
    const flat = spread(data, size);
    const out = Float64Array.from(flat);
    // Sums of the face middles and edge middles around a point, and of the far ends of its hard edges.
    const middles = new Float64Array(pointCount * size);
    const edges = new Float64Array(pointCount * size);
    const far = new Float64Array(pointCount * size);
    const beside = new Float64Array(edgeCount * size);
    for (let primitive = 0; primitive < primitiveCount; primitive += 1) {
      if (!face[primitive]) continue;
      for (let vertex = offsets[primitive]!; vertex < offsets[primitive + 1]!; vertex += 1)
        for (let part = 0; part < size; part += 1) {
          const middle = flat[centreOf[primitive]! * size + part]!;
          middles[vertexPoints[vertex]! * size + part]! += middle;
          beside[edgeOf[vertex]! * size + part]! += middle;
        }
    }
    for (let edge = 0; edge < edgeCount; edge += 1) {
      const hold = Math.min(1, sharp[edge]!);
      const [a, b] = [ends[edge * 2]!, ends[edge * 2 + 1]!];
      for (let part = 0; part < size; part += 1) {
        const at = (pointCount + edge) * size + part;
        const middle = flat[at]!;
        if (hold < 1) out[at] = middle * hold + (middle / 2 + beside[edge * size + part]! / 4) * (1 - hold);
        for (const [point, other] of [[a, b], [b, a]] as const) {
          if (faces[edge]! > 0) edges[point * size + part]! += middle;
          if (shapes(edge, point)) far[point * size + part]! += data[other * size + part]!;
        }
      }
    }
    for (let point = 0; point < pointCount; point += 1) {
      const count = around[point]!;
      const lines = hard[point]!;
      if (count === 0 && lines !== 2) continue;
      const hold = lines < 2 ? 0 : Math.min(1, hardness[point]! / lines);
      for (let part = 0; part < size; part += 1) {
        const at = point * size + part;
        const own = data[at]!;
        const held = lines === 2 ? own * 0.75 + far[at]! / 8 : own;
        const rounded = hold < 1 ? (middles[at]! / count + (2 * edges[at]!) / count + (count - 3) * own) / count : held;
        out[at] = held * hold + rounded * (1 - hold);
      }
    }
    return out;
  };

  const first = new Int32Array(total);
  for (let point = 0; point < pointCount; point += 1) first[point] = point;
  for (let edge = 0; edge < edgeCount; edge += 1) first[pointCount + edge] = ends[edge * 2]!;
  faceList.forEach((primitive, index) => (first[pointCount + edgeCount + index] = vertexPoints[offsets[primitive]!]!));

  const firstVertex = Int32Array.from(from, (vertex) => (vertex < 0 ? offsets[-1 - vertex]! : vertex));
  const vertexAverage = (data: ArrayLike<number>, size: number): Float64Array => {
    const out = new Float64Array(from.length * size);
    const corners = new Map<number, number[]>();
    for (let vertex = 0; vertex < from.length; vertex += 1) {
      const source = from[vertex]!;
      if (source < 0 && !corners.has(source)) {
        const [start, end] = [offsets[-1 - source]!, offsets[-source]!];
        corners.set(source, Array.from({ length: size }, (_, part) => {
          let sum = 0;
          for (let corner = start; corner < end; corner += 1) sum += data[corner * size + part]!;
          return sum / (end - start);
        }));
      }
      for (let part = 0; part < size; part += 1)
        out[vertex * size + part] = source < 0 ? corners.get(source)![part]! : (data[source * size + part]! + data[to[vertex]! * size + part]!) / 2;
    }
    return out;
  };

  const attributes = (set: AttributeSet, origin: Int32Array, blend?: (data: ArrayLike<number>, size: number) => Float64Array): AttributeSet => {
    const copy = { a: origin, b: origin, u: new Float64Array(origin.length) };
    // Text and whole numbers have no middle: they come from the first source.
    const convert = (attribute: AnyAttribute): AnyAttribute =>
      !blend || isStringAttribute(attribute) || (attribute.storage !== "f32" && attribute.storage !== "f64")
        ? interpolate(attribute, copy)
        : { ...attribute, data: attributeArrayFrom(attribute.storage, blend(attribute.data, attribute.size)) };
    return Object.fromEntries(Object.entries(set).filter(([name]) => name !== "N").map(([name, attribute]) => [name, convert(attribute)]));
  };
  /** A new point is in a group when everything it is made of is. */
  const pointGroups: Groups = Object.fromEntries(Object.entries(geometry.pointGroups).map(([name, mask]) => [name, Uint8Array.from(spread(mask, 1), (share) => (share === 1 ? 1 : 0))]));

  const creases = new Map<number, number>();
  for (let edge = 0; edge < edgeCount; edge += 1) {
    const left = sharp[edge]! - 1;
    if (faces[edge] === 2 && left > 0)
      for (const end of [ends[edge * 2]!, ends[edge * 2 + 1]!]) creases.set(end * total + pointCount + edge, left);
  }
  const poly = PRIMITIVE_KINDS.indexOf("poly");
  const sources = Int32Array.from(primitives);
  return {
    creases,
    geometry: createGeometry({
      pointCount: total,
      point: attributes(geometry.point, first, bilinear ? spread : smooth),
      vertex: attributes(geometry.vertex, firstVertex, vertexAverage),
      primitive: attributes(geometry.primitive, sources),
      detail: geometry.detail,
      topology: {
        vertexPoints: Int32Array.from(newPoints),
        offsets: Int32Array.from(newOffsets),
        kinds: new Uint8Array(primitives.length).fill(poly),
        closed: Uint8Array.from(sources, (primitive) => closed[primitive]!),
      },
      pointGroups,
      primitiveGroups: Object.fromEntries(Object.entries(geometry.primitiveGroups).map(([name, mask]) => [name, Uint8Array.from(sources, (primitive) => mask[primitive]!)])),
    }),
  };
}
