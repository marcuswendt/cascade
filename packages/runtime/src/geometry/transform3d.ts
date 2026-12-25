import {
  createGeometry,
  isStringAttribute,
  POSITION_ATTRIBUTE,
  type AnyAttribute,
  type Attribute,
  type AttributeSet,
  type Geometry,
  type Mat4,
  type Topology,
} from "@cascade/contracts";

import { positionAttribute } from "./attributes.js";
import { transformGeometry } from "./transform.js";

type Triple = readonly [number, number, number];
export const ROTATE_ORDERS = ["xyz", "xzy", "yxz", "yzx", "zxy", "zyx"] as const;
export type RotateOrder = (typeof ROTATE_ORDERS)[number];

export interface Transform3DParameters {
  readonly translate?: Triple;
  /** Degrees about each axis, right-handed. */
  readonly rotate?: Triple;
  readonly rotateOrder?: RotateOrder;
  readonly scale?: Triple;
  readonly uniformScale?: number;
  readonly pivot?: Triple;
}

type Mat3Rows = [number[], number[], number[]];

function multiply(a: Mat3Rows, b: Mat3Rows): Mat3Rows {
  return a.map((row) =>
    [0, 1, 2].map(
      (column) =>
        row[0]! * b[0][column]! + row[1]! * b[1][column]! + row[2]! * b[2][column]!,
    ),
  ) as Mat3Rows;
}

function rotation(axis: number, degrees: number): Mat3Rows {
  const turns = (((degrees % 360) + 360) % 360) / 90;
  // Quarter turns are exact, so a box stood on its side keeps clean corners.
  const [cos, sin] = Number.isInteger(turns)
    ? ([[1, 0], [0, 1], [-1, 0], [0, -1]][turns] as [number, number])
    : [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  const u = (axis + 1) % 3;
  const v = (axis + 2) % 3;
  const matrix: Mat3Rows = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  matrix[axis]![axis] = 1;
  matrix[u]![u] = cos;
  matrix[u]![v] = -sin;
  matrix[v]![u] = sin;
  matrix[v]![v] = cos;
  return matrix;
}

/**
 * Houdini's Transform in its default order: scale, then rotate, then translate,
 * the first two about the pivot. `rotateOrder` names the axes in the order they
 * are applied, so `xyz` turns about X first.
 */
export function transform3DMatrix(parameters: Transform3DParameters): Mat4 {
  const translate = parameters.translate ?? [0, 0, 0];
  const rotate = parameters.rotate ?? [0, 0, 0];
  const scale = parameters.scale ?? [1, 1, 1];
  const uniform = parameters.uniformScale ?? 1;
  const pivot = parameters.pivot ?? [0, 0, 0];
  let linear: Mat3Rows = [
    [scale[0] * uniform, 0, 0],
    [0, scale[1] * uniform, 0],
    [0, 0, scale[2] * uniform],
  ];
  for (const letter of parameters.rotateOrder ?? "xyz") {
    const axis = "xyz".indexOf(letter);
    linear = multiply(rotation(axis, rotate[axis]!), linear);
  }
  const offset = linear.map(
    (row, axis) =>
      translate[axis]! +
      pivot[axis]! -
      (row[0]! * pivot[0] + row[1]! * pivot[1] + row[2]! * pivot[2]),
  );
  const [a, b, c] = linear;
  return [
    a[0]!, b[0]!, c[0]!, 0,
    a[1]!, b[1]!, c[1]!, 0,
    a[2]!, b[2]!, c[2]!, 0,
    offset[0]!, offset[1]!, offset[2]!, 1,
  ] as unknown as Mat4;
}

/**
 * Apply a `mat4` to a model. Unlike `transformGeometry`, this widens a 2-wide
 * `P` to three, because asking for a 3D transform declares a 3D result; it
 * carries `N` on every level through the inverse transpose at its own length;
 * and it reverses closed primitives under a mirroring matrix, so a solid stays
 * wound outwards. No other attribute is touched.
 */
export function transformGeometry3D(geometry: Geometry, matrix: Mat4): Geometry {
  const moved = transformGeometry(widen(geometry), matrix);
  const m = matrix as unknown as readonly number[];
  // The cofactors are the inverse transpose times the determinant, so only its
  // sign is needed, and a flattening scale does not divide by zero.
  const cofactor = [
    [m[5]! * m[10]! - m[6]! * m[9]!, m[6]! * m[8]! - m[4]! * m[10]!, m[4]! * m[9]! - m[5]! * m[8]!],
    [m[2]! * m[9]! - m[1]! * m[10]!, m[0]! * m[10]! - m[2]! * m[8]!, m[1]! * m[8]! - m[0]! * m[9]!],
    [m[1]! * m[6]! - m[2]! * m[5]!, m[2]! * m[4]! - m[0]! * m[6]!, m[0]! * m[5]! - m[1]! * m[4]!],
  ] as const;
  const mirrored =
    m[0]! * cofactor[0][0]! + m[4]! * cofactor[1][0]! + m[8]! * cofactor[2][0]! < 0;
  const sign = mirrored ? -1 : 1;

  const withNormals = (set: AttributeSet): AttributeSet => {
    const normal = set.N;
    if (normal === undefined || isStringAttribute(normal)) return set;
    if (normal.size !== 2 && normal.size !== 3) return set;
    return { ...set, N: transformNormals(normal, cofactor, sign) };
  };
  const order = mirrored ? reversedOrder(moved.topology) : undefined;
  const vertex = withNormals(moved.vertex);
  return createGeometry({
    ...moved,
    point: withNormals(moved.point),
    vertex: order
      ? Object.fromEntries(
          Object.entries(vertex).map(([name, attribute]) => [
            name,
            reorder(attribute, order),
          ]),
        )
      : vertex,
    primitive: withNormals(moved.primitive),
    topology: order
      ? {
          ...moved.topology,
          vertexPoints: moved.topology.vertexPoints.map(
            (_, index, points) => points[order[index]!]!,
          ),
        }
      : moved.topology,
  });
}

function widen(geometry: Geometry): Geometry {
  const position = positionAttribute(geometry);
  if (position.size === 3) return geometry;
  const data = new Float64Array(geometry.pointCount * 3);
  for (let point = 0; point < geometry.pointCount; point += 1) {
    data[point * 3] = position.data[point * 2]!;
    data[point * 3 + 1] = position.data[point * 2 + 1]!;
  }
  return createGeometry({
    ...geometry,
    point: { ...geometry.point, [POSITION_ATTRIBUTE]: { storage: "f64", size: 3, data } },
  });
}

function transformNormals(
  normal: Attribute,
  cofactor: readonly (readonly number[])[],
  sign: number,
): Attribute {
  const count = normal.data.length / normal.size;
  // Whole-number storage would round a turned normal away, so it becomes f64.
  const storage = normal.storage === "f32" ? "f32" : "f64";
  const data =
    storage === "f32" ? new Float32Array(count * 3) : new Float64Array(count * 3);
  for (let index = 0; index < count; index += 1) {
    const x = normal.data[index * normal.size]!;
    const y = normal.data[index * normal.size + 1]!;
    const z = normal.size === 3 ? normal.data[index * 3 + 2]! : 0;
    // `cofactor[row][column]` is indexed by input axis first, as the matrix is.
    const out = [0, 1, 2].map(
      (axis) =>
        sign *
        (cofactor[0]![axis]! * x + cofactor[1]![axis]! * y + cofactor[2]![axis]! * z),
    );
    const length = Math.hypot(...out);
    const keep = length > 0 ? Math.hypot(x, y, z) / length : 0;
    out.forEach((value, axis) => {
      data[index * 3 + axis] = value * keep;
    });
  }
  return { storage, size: 3, data };
}

/** Each closed primitive's vertices, first kept and the rest reversed, which
 *  also turns a closed Bezier chain round without breaking its handles. */
function reversedOrder(topology: Topology): Int32Array {
  const order = Int32Array.from(topology.vertexPoints, (_, index) => index);
  topology.closed.forEach((closed, primitive) => {
    if (closed)
      order
        .subarray(topology.offsets[primitive]! + 1, topology.offsets[primitive + 1]!)
        .reverse();
  });
  return order;
}

function reorder(attribute: AnyAttribute, order: Int32Array): AnyAttribute {
  const { size } = attribute;
  const data = attribute.data.slice();
  order.forEach((from, to) => {
    for (let component = 0; component < size; component += 1)
      data[to * size + component] = attribute.data[from * size + component]!;
  });
  return { ...attribute, data } as AnyAttribute;
}
