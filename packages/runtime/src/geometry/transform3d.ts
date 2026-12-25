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
 * `P` to three, because asking for a 3D transform declares a 3D result, and it
 * reverses closed primitives under a mirroring matrix, so a solid stays wound
 * outwards. On every level it carries `N` as a normal (inverse transpose, own
 * length kept), `v` and `up` as vectors (rotation and scale, no translation)
 * and `orient` as an x, y, z, w quaternion (rotation only). No other attribute
 * is touched.
 *
 * A quaternion cannot hold a mirror. A mirrored `orient` keeps its mirrored
 * local y and z, the axes `up` and `N` stand for, and takes x from those two.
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

  const linear = [m.slice(0, 3), m.slice(4, 7), m.slice(8, 11)];
  const turn = quaternionOf(linear);
  const turnAttributes = (set: AttributeSet): AttributeSet => {
    const turned: Record<string, AnyAttribute> = {};
    for (const name of ["N", "v", "up", "orient"]) {
      const attribute = set[name];
      if (attribute === undefined || isStringAttribute(attribute)) continue;
      if (name === "orient") {
        if (attribute.size === 4)
          turned[name] = mapTuples(attribute, 4, ([x, y, z, w]) =>
            hamilton(turn, mirrored ? [x!, -y!, -z!, w!] : [x!, y!, z!, w!]),
          );
      } else if (attribute.size === 2 || attribute.size === 3) {
        turned[name] = mapTuples(attribute, 3, (value) =>
          name === "N"
            ? transformNormal(value, cofactor, sign)
            : combine(linear, value),
        );
      }
    }
    return { ...set, ...turned };
  };
  const order = mirrored ? reversedOrder(moved.topology) : undefined;
  const vertex = turnAttributes(moved.vertex);
  return createGeometry({
    ...moved,
    point: turnAttributes(moved.point),
    vertex: order
      ? Object.fromEntries(
          Object.entries(vertex).map(([name, attribute]) => [
            name,
            reorder(attribute, order),
          ]),
        )
      : vertex,
    primitive: turnAttributes(moved.primitive),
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

/** Rewrite each tuple; a 2-wide one is read as z = 0. */
function mapTuples(
  attribute: Attribute,
  size: 3 | 4,
  map: (value: readonly number[]) => readonly number[],
): Attribute {
  const count = attribute.data.length / attribute.size;
  // Whole-number storage would round a turned value away, so it becomes f64.
  const storage = attribute.storage === "f32" ? "f32" : "f64";
  const data =
    storage === "f32" ? new Float32Array(count * size) : new Float64Array(count * size);
  for (let index = 0; index < count; index += 1) {
    const start = index * attribute.size;
    data.set(map([...attribute.data.slice(start, start + attribute.size)]), index * size);
  }
  return { storage, size, data };
}

/** `columns` times `value`: each column is where one input axis goes. */
function combine(
  columns: readonly (readonly number[])[],
  value: readonly number[],
): number[] {
  const [x = 0, y = 0, z = 0] = value;
  return [0, 1, 2].map(
    (axis) => columns[0]![axis]! * x + columns[1]![axis]! * y + columns[2]![axis]! * z,
  );
}

function transformNormal(
  value: readonly number[],
  cofactor: readonly (readonly number[])[],
  sign: number,
): number[] {
  const out = combine(cofactor, value);
  const length = Math.hypot(...out);
  const keep = length > 0 ? (sign * Math.hypot(...value)) / length : 0;
  return out.map((component) => component * keep);
}

const cross = (a: readonly number[], b: readonly number[]): number[] => [
  a[1]! * b[2]! - a[2]! * b[1]!,
  a[2]! * b[0]! - a[0]! * b[2]!,
  a[0]! * b[1]! - a[1]! * b[0]!,
];

/** Unit length, or undefined for a direction a zero scale has flattened. */
function unit(a: readonly number[]): number[] | undefined {
  const length = Math.hypot(...a);
  return length > 0 ? a.map((component) => component / length) : undefined;
}

/**
 * The rotation in a matrix as x, y, z, w, built from where y and z go. Scale
 * comes before rotation here, so the columns are square to each other and their
 * lengths are the scale. A flattened axis is rebuilt from the other two.
 */
function quaternionOf(columns: readonly (readonly number[])[]): number[] {
  const across = (a: number[]): number[] =>
    unit(cross(a, Math.abs(a[0]!) < 0.9 ? [1, 0, 0] : [0, 1, 0]))!;
  const axes = columns.map(unit);
  for (let axis = 0; axis < 3; axis += 1) {
    const next = axes[(axis + 1) % 3];
    const last = axes[(axis + 2) % 3];
    axes[axis] ??= next && last ? cross(next, last) : across(next ?? last ?? [0, 0, 1]);
  }
  const y = axes[1]!;
  const x = unit(cross(y, axes[2]!)) ?? across(y);
  const z = cross(x, y);
  const trace = x[0]! + y[1]! + z[2]!;
  // Divide by the largest component, so a half turn loses no precision.
  const quaternion =
    trace > 0
      ? [y[2]! - z[1]!, z[0]! - x[2]!, x[1]! - y[0]!, 1 + trace]
      : x[0]! >= y[1]! && x[0]! >= z[2]!
        ? [1 + x[0]! - y[1]! - z[2]!, y[0]! + x[1]!, z[0]! + x[2]!, y[2]! - z[1]!]
        : y[1]! >= z[2]!
          ? [y[0]! + x[1]!, 1 + y[1]! - x[0]! - z[2]!, z[1]! + y[2]!, z[0]! - x[2]!]
          : [z[0]! + x[2]!, z[1]! + y[2]!, 1 + z[2]! - x[0]! - y[1]!, x[1]! - y[0]!];
  return unit(quaternion)!;
}

/** Quaternion product: `b`'s rotation first, then `a`'s. */
function hamilton(a: readonly number[], b: readonly number[]): number[] {
  const [ax, ay, az, aw] = a as [number, number, number, number];
  const [bx, by, bz, bw] = b as [number, number, number, number];
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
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
