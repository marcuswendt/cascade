import { createGeometry, emptyGeometry, POSITION_ATTRIBUTE, PRIMITIVE_KINDS, type AttributeSet, type Geometry, type Topology } from "@cascade/contracts";

import { createStringAttribute, geometryError } from "../attributes.js";
import { faceAreaVector, positionReader } from "../faces.js";
import { fuseGeometry } from "../fuse.js";
import { analyseMesh } from "../meshCheck.js";

/** What a model file holds, before it is made a solid. Every index is already checked. */
export interface ModelMesh {
  /** Three per point. */
  readonly positions: ArrayLike<number>;
  /** The point of each face corner. */
  readonly corners: ArrayLike<number>;
  /** Where each face starts in `corners`, and one more for the end. */
  readonly offsets: ArrayLike<number>;
  /** Values per corner. A zero `N` means the file gave none. */
  readonly vertex?: Readonly<Record<string, { readonly size: number; readonly data: ArrayLike<number> }>>;
  /** Strings per face. */
  readonly primitive?: Readonly<Record<string, readonly string[]>>;
}

export interface ModelOptions {
  /** Points at most this far apart become one; zero joins exact duplicates only. */
  readonly weldDistance?: number;
  /** The file's Z points up: turn it to Cascade's Y. */
  readonly zUp?: boolean;
}

/** More than this is refused before anything is allocated for it: a small GLB can place one mesh many times. */
export const MAX_MODEL_CORNERS = 60_000_000;

export function checkModelSize(corners: number): void {
  if (!(corners <= MAX_MODEL_CORNERS)) geometryError("model-size", `The model has more than ${MAX_MODEL_CORNERS / 3_000_000} million triangles; reduce it before importing`);
}

interface Faces {
  readonly positions: Float64Array;
  readonly points: Int32Array;
  readonly offsets: Int32Array;
  /** The file's face and corner each came from. */
  readonly faceSource: Int32Array;
  readonly cornerSource: Int32Array;
}

/**
 * A model file as solid geometry: closed `poly` faces over shared points,
 * wound outwards. The file's own points are kept when they already make a
 * solid; otherwise duplicates are welded, which is what closes an STL, or a
 * GLB split along its seams. Holes stay holes, for FillHoles to close.
 */
export function modelGeometry(mesh: ModelMesh, options: ModelOptions = {}): Geometry {
  const { weldDistance = 0, zUp = false } = options;
  if (!(weldDistance >= 0 && weldDistance < Infinity)) geometryError("model-weld", "Weld Distance must be zero or more");
  if (mesh.offsets.length < 2) return emptyGeometry(3);
  const positions = Float64Array.from(mesh.positions);
  for (const value of positions) if (!Number.isFinite(value)) geometryError("model-position", "The model has a point that is not at a finite position");
  if (zUp) turnUpright(positions);
  const points = Int32Array.from(mesh.corners);

  let faces = weldDistance > 0 ? undefined : cleanFaces(mesh, positions, points);
  let flips = faces && outward(faces);
  if (!faces || !flips?.solid) {
    const welded = weld(mesh, positions, points, weldDistance);
    faces = cleanFaces(mesh, welded.positions, welded.points);
    flips = outward(faces);
  }
  return finish(mesh, faces, flips.flipped, zUp);
}

/** Z up to Y up: a quarter turn about X. */
function turnUpright(values: Float64Array): void {
  for (let at = 0; at < values.length; at += 3) {
    const y = values[at + 1]!;
    values[at + 1] = values[at + 2]!;
    values[at + 2] = -y;
  }
}

function weld(mesh: ModelMesh, positions: Float64Array, points: Int32Array, distance: number): { positions: Float64Array; points: Int32Array } {
  const count = positions.length / 3;
  // Open addressing over the bits of each position: a string key per point is
  // too slow, and a Map too small, for a scan of some millions of triangles.
  let slots = 16;
  while (slots < count * 2) slots *= 2;
  const table = new Int32Array(slots).fill(-1);
  const value = new Float64Array(3);
  const bits = new Int32Array(value.buffer);
  const kept = new Float64Array(positions.length);
  const target = new Int32Array(count);
  let made = 0;
  for (let point = 0; point < count; point += 1) {
    for (let axis = 0; axis < 3; axis += 1) value[axis] = positions[point * 3 + axis]! + 0; // -0 + 0 is 0
    let hash = 0x811c9dc5;
    for (let word = 0; word < 6; word += 1) {
      hash = Math.imul(hash ^ bits[word]!, 0x5bd1e995);
      hash ^= hash >>> 15;
    }
    let slot = (hash >>> 0) % slots;
    let match = table[slot]!;
    while (match !== -1 && (kept[match * 3] !== value[0] || kept[match * 3 + 1] !== value[1] || kept[match * 3 + 2] !== value[2])) {
      slot = (slot + 1) % slots;
      match = table[slot]!;
    }
    if (match === -1) {
      match = made;
      table[slot] = made;
      kept.set(value, made * 3);
      made += 1;
    }
    target[point] = match;
  }
  const joined = { positions: kept.slice(0, made * 3), points: points.map((point) => target[point]!) };
  if (distance === 0) return joined;
  const fused = fuseGeometry(bare(joined.positions, joined.points, Int32Array.from(mesh.offsets)), { distance });
  return { positions: Float64Array.from(fused.point[POSITION_ATTRIBUTE]!.data as ArrayLike<number>), points: fused.topology.vertexPoints };
}

/** Without the corners that repeat a point and the faces that leaves with no area. */
function cleanFaces(mesh: ModelMesh, positions: Float64Array, points: Int32Array): Faces {
  const corners = new Int32Array(points.length);
  const cornerSource = new Int32Array(points.length);
  const offsets: number[] = [0];
  const faceSource: number[] = [];
  let used = 0;
  for (let face = 0; face + 1 < mesh.offsets.length; face += 1) {
    const start = used;
    const end = mesh.offsets[face + 1]!;
    for (let corner = mesh.offsets[face]!; corner < end; corner += 1) {
      const point = points[corner]!;
      if (used > start && corners[used - 1] === point) continue;
      corners[used] = point;
      cornerSource[used] = corner;
      used += 1;
    }
    while (used - start > 1 && corners[used - 1] === corners[start]) used -= 1;
    if (used - start < 3) {
      used = start;
      continue;
    }
    offsets.push(used);
    faceSource.push(face);
  }
  return { positions, points: corners.slice(0, used), offsets: Int32Array.from(offsets), faceSource: Int32Array.from(faceSource), cornerSource: cornerSource.slice(0, used) };
}

/**
 * Which faces to turn round so that each piece agrees with itself, and each
 * closed piece faces outwards. A hollow inside another piece keeps facing in.
 */
function outward(faces: Faces): { flipped: Uint8Array; solid: boolean } {
  const flipped = agreeing(faces);
  const analyse = () => analyseMesh(bare(faces.positions, turned(faces, flipped).points, faces.offsets));
  let analysis = analyse();
  const inside = analysis.parts.reduce((sum, part) => sum + (part.volume ?? 0), 0) < 0;
  if (inside) {
    for (let face = 0; face < flipped.length; face += 1) flipped[face]! ^= 1;
    analysis = analyse();
  }
  const wrong = analysis.parts.map((part) => part.volume !== null && part.volume < 0 && !part.cavity);
  if (wrong.includes(true)) {
    analysis.partOfPrimitive.forEach((part, face) => {
      if (wrong[part]) flipped[face]! ^= 1;
    });
    analysis = analyse();
  }
  return { flipped, solid: analysis.solid };
}

/** Walk each piece across its shared edges; the direction most of its faces have wins. */
function agreeing({ points, offsets }: Faces): Uint8Array {
  const count = offsets.length - 1;
  const faceOf = new Int32Array(points.length);
  const next = new Int32Array(points.length);
  for (let face = 0; face < count; face += 1)
    for (let corner = offsets[face]!; corner < offsets[face + 1]!; corner += 1) {
      faceOf[corner] = face;
      next[corner] = points[corner + 1 < offsets[face + 1]! ? corner + 1 : offsets[face]!]!;
    }
  const low = (corner: number) => Math.min(points[corner]!, next[corner]!);
  const high = (corner: number) => Math.max(points[corner]!, next[corner]!);
  let pointCount = 0;
  for (const point of points) if (point >= pointCount) pointCount = point + 1;
  // Two stable counting sorts bring the uses of an edge together, whatever the mesh looks like.
  const order = countingSort(countingSort(Int32Array.from(points.keys()), high, pointCount), low, pointCount);
  const partner = new Int32Array(points.length).fill(-1);
  for (let start = 0; start < order.length; ) {
    const corner = order[start]!;
    let end = start + 1;
    while (end < order.length && low(order[end]!) === low(corner) && high(order[end]!) === high(corner)) end += 1;
    if (end - start === 2) {
      partner[corner] = order[start + 1]!;
      partner[order[start + 1]!] = corner;
    }
    start = end;
  }

  const flipped = new Uint8Array(count);
  const seen = new Uint8Array(count);
  const piece = new Int32Array(count);
  for (let first = 0; first < count; first += 1) {
    if (seen[first]) continue;
    seen[first] = 1;
    piece[0] = first;
    let size = 1;
    let turnedCount = 0;
    for (let at = 0; at < size; at += 1) {
      const face = piece[at]!;
      turnedCount += flipped[face]!;
      for (let corner = offsets[face]!; corner < offsets[face + 1]!; corner += 1) {
        const other = partner[corner]!;
        if (other === -1 || seen[faceOf[other]!]) continue;
        const neighbour = faceOf[other]!;
        seen[neighbour] = 1;
        flipped[neighbour] = flipped[face]! ^ (points[other] === points[corner] ? 1 : 0);
        piece[size] = neighbour;
        size += 1;
      }
    }
    if (turnedCount * 2 > size) for (let at = 0; at < size; at += 1) flipped[piece[at]!]! ^= 1;
  }
  return flipped;
}

function countingSort(items: Int32Array, key: (item: number) => number, keys: number): Int32Array {
  const starts = new Int32Array(keys + 1);
  for (const item of items) starts[key(item) + 1]! += 1;
  for (let at = 0; at < keys; at += 1) starts[at + 1]! += starts[at]!;
  const sorted = new Int32Array(items.length);
  for (const item of items) sorted[starts[key(item)]!++] = item;
  return sorted;
}

/** The corners in their final order: a flipped face runs backwards. */
function turned({ points, offsets, cornerSource }: Faces, flipped: Uint8Array): { points: Int32Array; cornerSource: Int32Array } {
  const result = { points: points.slice(), cornerSource: cornerSource.slice() };
  flipped.forEach((flip, face) => {
    if (!flip) return;
    result.points.subarray(offsets[face]!, offsets[face + 1]!).reverse();
    result.cornerSource.subarray(offsets[face]!, offsets[face + 1]!).reverse();
  });
  return result;
}

function topologyOf(points: Int32Array, offsets: Int32Array): Topology {
  const count = offsets.length - 1;
  return { vertexPoints: points, offsets, kinds: new Uint8Array(count).fill(PRIMITIVE_KINDS.indexOf("poly")), closed: new Uint8Array(count).fill(1) };
}

function bare(positions: Float64Array, points: Int32Array, offsets: Int32Array): Geometry {
  return createGeometry({
    pointCount: positions.length / 3,
    point: { [POSITION_ATTRIBUTE]: { storage: "f64", size: 3, data: positions } },
    topology: topologyOf(points, offsets),
  });
}

function finish(mesh: ModelMesh, faces: Faces, flipped: Uint8Array, zUp: boolean): Geometry {
  const { points, cornerSource } = turned(faces, flipped);
  // Points no face uses are left out.
  const renumbered = new Int32Array(faces.positions.length / 3).fill(-1);
  const positions = new Float64Array(faces.positions.length);
  let pointCount = 0;
  points.forEach((point, corner) => {
    if (renumbered[point] === -1) {
      positions.set(faces.positions.subarray(point * 3, point * 3 + 3), pointCount * 3);
      renumbered[point] = pointCount;
      pointCount += 1;
    }
    points[corner] = renumbered[point]!;
  });
  const shape = bare(positions.slice(0, pointCount * 3), points, faces.offsets);

  const vertex: Record<string, AttributeSet[string]> = {};
  for (const [name, { size, data }] of Object.entries(mesh.vertex ?? {})) {
    const values = new Float32Array(points.length * size);
    cornerSource.forEach((source, corner) => {
      for (let part = 0; part < size; part += 1) values[corner * size + part] = data[source * size + part]!;
    });
    if (name === "N") finishNormals(shape, values, flipped, zUp);
    vertex[name] = { storage: "f32", size, data: values };
  }
  const primitive = Object.fromEntries(Object.entries(mesh.primitive ?? {}).map(([name, values]) =>
    [name, createStringAttribute(Array.from(faces.faceSource, (face) => values[face]!))]));
  return createGeometry({ pointCount, point: shape.point, vertex, primitive, topology: shape.topology });
}

/** Unit length, on the outer side of a face that was turned, and the face's own where the file has none. */
function finishNormals(shape: Geometry, normals: Float32Array, flipped: Uint8Array, zUp: boolean): void {
  const read = positionReader(shape);
  const { offsets } = shape.topology;
  for (let face = 0; face < shape.primitiveCount; face += 1) {
    const area = faceAreaVector(shape, face, read);
    const faceLength = Math.hypot(...area) || 1;
    for (let corner = offsets[face]!; corner < offsets[face + 1]!; corner += 1) {
      let [x, y, z] = [normals[corner * 3]!, normals[corner * 3 + 1]!, normals[corner * 3 + 2]!];
      if (zUp) [y, z] = [z, -y];
      let length = Math.hypot(x, y, z);
      if (!(length > 0 && length < Infinity)) [x, y, z, length] = [...area, faceLength];
      if (flipped[face] && x * area[0] + y * area[1] + z * area[2] < 0) length = -length;
      normals.set([x / length, y / length, z / length], corner * 3);
    }
  }
}
