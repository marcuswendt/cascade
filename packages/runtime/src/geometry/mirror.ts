import { isStringAttribute, type AttributeSet, type Geometry, type Mat4 } from "@cascade/contracts";

import { geometryError, positionAttribute } from "./attributes.js";
import { attributeArray, createGeometry } from "@cascade/contracts";
import { clipGeometry } from "./clip.js";
import { disjointSets } from "./disjointSets.js";
import { mergeGeometries } from "./merge.js";
import { primitivePoints } from "./primitives.js";
import { dot, planeOf, Rebuild, whole, type PlaneOptions } from "./rebuild.js";
import { transformGeometry3D } from "./transform3d.js";

export interface MirrorOptions extends PlaneOptions {
  /** First remove what is below the plane, so the result is symmetrical. */
  readonly clip?: boolean;
  /** Return the input with its mirror image, not the image alone. */
  readonly keepOriginal?: boolean;
  /** Join each point on the plane with its own image. */
  readonly consolidate?: boolean;
  /** How close to the plane a point counts as on it. */
  readonly tolerance?: number;
  /** A primitive group for the image; an empty name makes none. */
  readonly mirrorGroup?: string;
}

/**
 * Reflect a geometry in a plane. The image is wound the other way round, so a
 * solid's image faces outwards too. Joining the seam also removes the polygons
 * that lie in the plane, when they are part of a larger surface: they would
 * be a wall inside the joined shape.
 */
export function mirrorGeometry(geometry: Geometry, options: MirrorOptions = {}): Geometry {
  const { direction = [1, 0, 0], clip = false, keepOriginal = true, consolidate = true, tolerance = 0.001, mirrorGroup } = options;
  const plane = planeOf({ ...options, direction });
  if (!(tolerance >= 0)) geometryError("mirror-tolerance", "Seam Tolerance must be zero or more");
  if (geometry.pointCount === 0) return geometry;
  const { normal, offset } = plane;
  const matrix = Array.from({ length: 16 }, (_, index) => {
    const row = index % 4;
    const column = Math.floor(index / 4);
    if (row === 3) return column === 3 ? 1 : 0;
    if (column === 3) return 2 * offset * normal[row]!;
    return (row === column ? 1 : 0) - 2 * normal[row]! * normal[column]!;
  }) as unknown as Mat4;

  const half = clip ? clipGeometry(geometry, { ...options, direction, keep: "above", fill: false, tolerance }) : geometry;
  // 2D geometry stays 2D unless the plane leans out of its own.
  const flat = positionAttribute(geometry).size === 2 && normal[2] === 0;
  const turned = transformGeometry3D(half, matrix);
  const image = flat ? narrow(turned, half) : turned;
  const inputs = keepOriginal ? [half, image] : [image];
  const merged = mergeGeometries(inputs);
  const count = keepOriginal ? half.pointCount : 0;
  const isImage = (primitive: number): boolean => primitive >= merged.primitiveCount - image.primitiveCount;

  const result = new Rebuild(merged, positionAttribute(merged).size);
  const joins = keepOriginal && consolidate;
  const onPlane = new Uint8Array(half.pointCount);
  if (joins)
    for (let point = 0; point < half.pointCount; point += 1)
      onPlane[point] = Math.abs(dot(normal, result.at(point)) - offset) <= tolerance ? 1 : 0;
  const walls = joins ? wallsIn(half, onPlane) : new Uint8Array(half.primitiveCount);
  // An image keeps its number, and is dropped when nothing uses it.
  result.addSourcePoints((point) => point >= count && onPlane[point - count] === 1);
  if (mirrorGroup) result.group(mirrorGroup);
  for (let primitive = 0; primitive < merged.primitiveCount; primitive += 1) {
    if (walls[primitive % half.primitiveCount]) continue;
    const start = merged.topology.offsets[primitive]!;
    const points = [...primitivePoints(merged, primitive)];
    result.addPrimitive(
      primitive,
      points.map((point) => (joins && point >= count && onPlane[point - count] ? point - count : point)),
      points.map((_, index) => whole(start + index)),
      isImage(primitive) ? mirrorGroup : undefined,
    );
  }
  return result.build();
}

/** Primitives wholly in the plane whose connected piece also leaves it. */
function wallsIn(geometry: Geometry, onPlane: Uint8Array): Uint8Array {
  const walls = new Uint8Array(geometry.primitiveCount);
  if (!onPlane.includes(1)) return walls;
  const pieces = disjointSets(geometry.pointCount);
  for (let primitive = 0; primitive < geometry.primitiveCount; primitive += 1) {
    const points = [...primitivePoints(geometry, primitive)];
    for (const point of points) pieces.join(points[0]!, point);
    if (geometry.topology.closed[primitive] && points.length > 0 && points.every((point) => onPlane[point])) walls[primitive] = 1;
  }
  const leaves = new Set<number>();
  onPlane.forEach((on, point) => {
    if (!on) leaves.add(pieces.find(point));
  });
  walls.forEach((wall, primitive) => {
    if (wall && !leaves.has(pieces.find([...primitivePoints(geometry, primitive)][0]!))) walls[primitive] = 0;
  });
  return walls;
}

/** Vectors a 3D transform widened, back at the width they had. */
function narrow(turned: Geometry, before: Geometry): Geometry {
  const level = (set: AttributeSet, was: AttributeSet): AttributeSet =>
    Object.fromEntries(Object.entries(set).map(([name, attribute]) => {
      const size = was[name]?.size;
      if (isStringAttribute(attribute) || size === undefined || size === attribute.size) return [name, attribute];
      const data = attributeArray(attribute.storage, (attribute.data.length / attribute.size) * size);
      for (let index = 0; index < data.length; index += 1)
        data[index] = attribute.data[Math.floor(index / size) * attribute.size + (index % size)]!;
      return [name, { ...attribute, size, data }];
    }));
  return createGeometry({
    ...turned,
    point: level(turned.point, before.point),
    vertex: level(turned.vertex, before.vertex),
    primitive: level(turned.primitive, before.primitive),
  });
}
