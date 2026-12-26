import {
  createGeometry,
  isStringAttribute,
  type AttributeSet,
  type Geometry,
  type Groups,
} from "@cascade/contracts";

import { geometryError } from "./attributes.js";
import type { GroupLevel } from "./groups.js";
import { gatherVolumes, volumeReader } from "./volumes.js";

export interface DeleteOptions {
  /** Leave the points that only deleted primitives used. */
  readonly keepPoints?: boolean;
  /** Drop groups that end up with no members. */
  readonly deleteUnusedGroups?: boolean;
}

/**
 * Delete the elements a mask marks, by Houdini's Blast. A primitive that uses a
 * deleted point goes whole, so none is left with fewer corners than it had.
 * Points that only deleted primitives used go too; points no primitive used
 * before stay. Everything left keeps its order, attributes and groups.
 */
export function deleteElements(
  geometry: Geometry,
  level: GroupLevel,
  mask: Uint8Array,
  options: DeleteOptions = {},
): Geometry {
  const { pointCount, vertexCount, primitiveCount, topology } = geometry;
  const { vertexPoints, offsets } = topology;
  const expected = level === "point" ? pointCount : primitiveCount;
  if (mask.length !== expected)
    geometryError("group-length", `the selection covers ${mask.length} of ${expected} elements`);

  const primitives: number[] = [];
  const vertices: number[] = [];
  const keepPoint = new Uint8Array(pointCount).fill(1);
  if (level === "point") for (let point = 0; point < pointCount; point += 1) if (mask[point]) keepPoint[point] = 0;
  const orphaned = new Uint8Array(pointCount);
  for (let primitive = 0; primitive < primitiveCount; primitive += 1) {
    const start = offsets[primitive]!;
    const end = offsets[primitive + 1]!;
    let gone = level === "primitive" && mask[primitive] !== 0;
    for (let vertex = start; vertex < end && !gone; vertex += 1) gone = keepPoint[vertexPoints[vertex]!] === 0;
    if (gone) {
      for (let vertex = start; vertex < end; vertex += 1) orphaned[vertexPoints[vertex]!] = 1;
      continue;
    }
    primitives.push(primitive);
    for (let vertex = start; vertex < end; vertex += 1) vertices.push(vertex);
  }
  if (!options.keepPoints) {
    for (const vertex of vertices) orphaned[vertexPoints[vertex]!] = 0;
    for (let point = 0; point < pointCount; point += 1) if (orphaned[point]) keepPoint[point] = 0;
  }

  const points: number[] = [];
  const renumbered = new Int32Array(pointCount);
  for (let point = 0; point < pointCount; point += 1)
    if (keepPoint[point]) renumbered[point] = points.push(point) - 1;

  const newOffsets = new Int32Array(primitives.length + 1);
  primitives.forEach((primitive, index) => {
    newOffsets[index + 1] = newOffsets[index]! + offsets[primitive + 1]! - offsets[primitive]!;
  });
  return createGeometry({
    pointCount: points.length,
    point: gatherAttributes(geometry.point, points, pointCount),
    vertex: gatherAttributes(geometry.vertex, vertices, vertexCount),
    primitive: gatherAttributes(geometry.primitive, primitives, primitiveCount),
    detail: geometry.detail,
    topology: {
      vertexPoints: Int32Array.from(vertices, (vertex) => renumbered[vertexPoints[vertex]!]!),
      offsets: newOffsets,
      kinds: gather(topology.kinds, primitives, 1),
      closed: gather(topology.closed, primitives, 1),
    },
    pointGroups: gatherGroups(geometry.pointGroups, points, options),
    primitiveGroups: gatherGroups(geometry.primitiveGroups, primitives, options),
    volumes: gatherVolumes(volumeReader(geometry), primitives),
  });
}

/** The chosen elements of a flat array, `size` numbers each. */
export function gather<T extends Float64Array | Float32Array | Int32Array | Uint8Array>(
  data: T,
  elements: ArrayLike<number>,
  size: number,
): T {
  const result = new (data.constructor as new (length: number) => T)(elements.length * size);
  for (let index = 0; index < elements.length; index += 1)
    for (let component = 0; component < size; component += 1)
      result[index * size + component] = data[elements[index]! * size + component]!;
  return result;
}

/** The chosen elements of an attribute set. Same arrays back when nothing went. */
export function gatherAttributes(set: AttributeSet, elements: ArrayLike<number>, count: number): AttributeSet {
  // Nothing went at this level, so its arrays are shared.
  if (elements.length === count) return set;
  return Object.fromEntries(Object.entries(set).map(([name, attribute]) => [
    name,
    isStringAttribute(attribute)
      ? { ...attribute, data: gather(attribute.data, elements, 1) }
      : { ...attribute, data: gather(attribute.data, elements, attribute.size) },
  ]));
}

export function gatherGroups(groups: Groups, elements: ArrayLike<number>, { deleteUnusedGroups }: DeleteOptions): Groups {
  return Object.fromEntries(
    Object.entries(groups)
      .map(([name, mask]) => [name, gather(mask, elements, 1)] as const)
      .filter(([, mask]) => !deleteUnusedGroups || mask.includes(1)),
  );
}
