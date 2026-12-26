import { PRIMITIVE_KINDS, createGeometry } from "@cascade/contracts";

import { geometryOf, grid } from "./volumeFixtures.mjs";

/** One face with its own points, `width` numbers a point. */
export function face(points, width = 3) {
  return createGeometry({
    pointCount: points.length,
    point: { P: { storage: "f64", size: width, data: Float64Array.from(points.flat()) } },
    topology: {
      vertexPoints: Int32Array.from(points, (_, index) => index),
      offsets: Int32Array.of(0, points.length),
      kinds: Uint8Array.of(PRIMITIVE_KINDS.indexOf("poly")),
      closed: Uint8Array.of(1),
    },
  });
}

/** Lopsided, off the origin and out of the plane, so that a wrong 3x3 shows. */
export const solid = face([[0, 0, 0], [2, 0, 0.5], [0, 1, 1.5]]);
export const wedge = face([[1, 1, -1], [3, 1, 0], [1, 4, 2]]);
export const flat = face([[0, 0], [2, 0], [0.5, 1]], 2);

export const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
/** A quarter turn about z, then uneven scale and shear: columns are where x, y and z go. */
export const SKEW = [0, 2, 0, -3, 0.5, 0, 0.25, 0, 1];
export const MIRROR = [-1, 0, 0, 0, 1, 0, 0, 0, 1];

export const copy = (shape, at = [0, 0, 0], matrix = IDENTITY) => ({ shape, at, matrix });

/**
 * Geometry from a list of primitives: `copy(...)` is a packed copy, a volume
 * stands for itself, and a number is a triangle starting at that x.
 */
export function packedGeometry(items, extra = {}, width = 3) {
  const P = [];
  const vertexPoints = [];
  const offsets = [0];
  const kinds = [];
  const shapes = [];
  const shape = [];
  const transforms = [];
  const volumes = [];
  const addPoint = (place) => vertexPoints.push(P.push(place.slice(0, width)) - 1);
  for (const item of items) {
    if (typeof item === "number") {
      for (const corner of [[item, 0, 0], [item + 1, 0, 0], [item, 1, 0]]) addPoint(corner);
      kinds.push("poly");
    } else if (item.shape) {
      addPoint(item.at);
      if (!shapes.includes(item.shape)) shapes.push(item.shape);
      shape.push(shapes.indexOf(item.shape));
      transforms.push(...item.matrix);
      kinds.push("packed");
    } else {
      volumes.push(item);
      kinds.push("volume");
    }
    offsets.push(vertexPoints.length);
  }
  return createGeometry({
    pointCount: P.length,
    point: { P: { storage: "f64", size: width, data: Float64Array.from(P.flat()) } },
    topology: {
      vertexPoints: Int32Array.from(vertexPoints),
      offsets: Int32Array.from(offsets),
      kinds: Uint8Array.from(kinds, (kind) => PRIMITIVE_KINDS.indexOf(kind)),
      closed: Uint8Array.from(kinds, (kind) => (kind === "poly" ? 1 : 0)),
    },
    volumes,
    packed: shape.length ? { shapes, shape: Int32Array.from(shape), transforms: Float64Array.from(transforms) } : undefined,
    ...extra,
  });
}

export { geometryOf, grid };

export function pointAt({ point: { P } }, index) {
  return [0, 1, 2].map((axis) => (axis < P.size ? P.data[index * P.size + axis] : 0));
}

/**
 * Where every primitive's corners are, a packed copy's shape expanded by hand:
 * each shape point `s` stands at `P + M * s`. A volume is its name.
 */
export function expanded(geometry) {
  const { kinds, offsets, vertexPoints } = geometry.topology;
  let entry = 0;
  let volume = 0;
  return Array.from(kinds, (kind, primitive) => {
    if (PRIMITIVE_KINDS[kind] === "volume") return geometry.volumes[volume++].name;
    const corners = [];
    for (let vertex = offsets[primitive]; vertex < offsets[primitive + 1]; vertex += 1)
      corners.push(pointAt(geometry, vertexPoints[vertex]));
    if (PRIMITIVE_KINDS[kind] !== "packed") return corners;
    const shape = geometry.packed.shapes[geometry.packed.shape[entry]];
    const m = geometry.packed.transforms.slice(entry * 9, entry * 9 + 9);
    entry += 1;
    return Array.from({ length: shape.pointCount }, (_, index) => {
      const s = pointAt(shape, index);
      return [0, 1, 2].map((axis) => corners[0][axis] + m[axis] * s[0] + m[3 + axis] * s[1] + m[6 + axis] * s[2]);
    });
  });
}
