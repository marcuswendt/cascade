import type { Geometry } from "@cascade/contracts";

import { geometryError } from "./attributes.js";
import { GeometryBuilder } from "./builder.js";

/**
 * The solid generators. A solid is Houdini's polygon model: closed `poly`
 * primitives over a 3-wide `P`, wound counter-clockwise seen from outside, with
 * neighbouring faces sharing their points. A closed solid therefore uses every
 * edge exactly twice, once in each direction, which is what `analyseMesh`
 * checks and what a boolean needs.
 *
 * A size that would fold a solid flat or through itself is refused rather than
 * built, so a generator never hands on a bad solid.
 */

type Triple = readonly [number, number, number];
export type SolidAxis = "x" | "y" | "z";
export type GridPlane = "xy" | "yz" | "zx";

function finite(values: readonly number[], what: string): void {
  if (!values.every(Number.isFinite))
    geometryError("solid-value", `${what} must be finite`);
}

function positive(values: readonly number[], what: string): void {
  finite(values, what);
  if (values.some((value) => value <= 0))
    geometryError("solid-size", `${what} must be greater than zero`);
}

function count(value: number, minimum: number, what: string): number {
  if (!Number.isSafeInteger(value) || value < minimum)
    geometryError(
      "solid-divisions",
      `${what} must be a whole number of at least ${minimum}; got ${value}`,
    );
  return value;
}

export interface BoxOptions {
  readonly size?: Triple;
  readonly center?: Triple;
  /** Faces along each axis. */
  readonly divisions?: Triple;
}

export function boxGeometry(options: BoxOptions = {}): Geometry {
  const size = options.size ?? [1, 1, 1];
  const center = options.center ?? [0, 0, 0];
  const divisions = options.divisions ?? [1, 1, 1];
  positive(size, "box size");
  finite(center, "box center");
  for (const value of divisions) count(value, 1, "box divisions");

  const builder = new GeometryBuilder({ positionSize: 3 });
  const points = new Map<number, number>();
  const pointAt = (cell: readonly number[]): number => {
    const key =
      cell[0]! +
      (divisions[0] + 1) * (cell[1]! + (divisions[1] + 1) * cell[2]!);
    let point = points.get(key);
    if (point === undefined) {
      point = builder.addPoints(
        cell.map(
          (step, axis) =>
            center[axis]! + size[axis]! * (step / divisions[axis]! - 0.5),
        ),
      );
      points.set(key, point);
    }
    return point;
  };

  for (let axis = 0; axis < 3; axis += 1) {
    // u x v = axis, so (u, v) order is counter-clockwise seen from +axis.
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    for (const level of [0, divisions[axis]!]) {
      const corner = (i: number, j: number): number => {
        const cell = [0, 0, 0];
        cell[axis] = level;
        cell[u] = i;
        cell[v] = j;
        return pointAt(cell);
      };
      for (let j = 0; j < divisions[v]!; j += 1)
        for (let i = 0; i < divisions[u]!; i += 1) {
          const face = [
            corner(i, j),
            corner(i + 1, j),
            corner(i + 1, j + 1),
            corner(i, j + 1),
          ];
          if (level === 0) face.reverse();
          builder.addPrimitive(face, { closed: true });
        }
    }
  }
  return builder.build();
}

interface Revolution {
  /**
   * `[radius, height]` stations, travelling so that outside is on the right:
   * upwards along an outer wall. A radius of zero is one shared point.
   */
  readonly profile: readonly (readonly [number, number])[];
  readonly columns: number;
  /** The last station joins back to the first, as a torus's does. */
  readonly loop?: boolean;
  /** Close a first or last station of non-zero radius with one polygon. */
  readonly caps?: boolean;
  readonly axis: SolidAxis;
  readonly center: Triple;
  /** Per-axis scale, applied before the centre. */
  readonly scale?: Triple;
}

/** Revolve a profile around an axis: the sphere, the tube and the torus. */
function revolve(options: Revolution): Geometry {
  const { profile, columns, axis, center } = options;
  const scale = options.scale ?? [1, 1, 1];
  // Cyclic, so every orientation is a rotation of the Y one and none mirrors.
  const shift = { y: 0, z: 1, x: 2 }[axis];
  const builder = new GeometryBuilder({ positionSize: 3 });
  const add = (x: number, y: number, z: number): number => {
    const from = [x, y, z];
    return builder.addPoints(
      [0, 1, 2].map(
        (to) => center[to]! + scale[to]! * from[(to - shift + 3) % 3]!,
      ),
    );
  };

  const rings = profile.map(([radius, height]) => {
    if (radius === 0) return [add(0, height, 0)];
    const ring: number[] = [];
    for (let column = 0; column < columns; column += 1) {
      const angle = (2 * Math.PI * column) / columns;
      ring.push(add(radius * Math.cos(angle), height, -radius * Math.sin(angle)));
    }
    return ring;
  });

  const bands = options.loop ? rings.length : rings.length - 1;
  for (let band = 0; band < bands; band += 1) {
    const from = rings[band]!;
    const to = rings[(band + 1) % rings.length]!;
    for (let column = 0; column < columns; column += 1) {
      const next = (column + 1) % columns;
      const face =
        from.length === 1
          ? [from[0]!, to[next]!, to[column]!]
          : to.length === 1
            ? [from[column]!, from[next]!, to[0]!]
            : [from[column]!, from[next]!, to[next]!, to[column]!];
      builder.addPrimitive(face, { closed: true });
    }
  }

  if (options.caps) {
    const first = rings[0]!;
    const last = rings[rings.length - 1]!;
    if (first.length > 1)
      builder.addPrimitive([...first].reverse(), { closed: true });
    if (last.length > 1) builder.addPrimitive(last, { closed: true });
  }
  return builder.build();
}

export interface SphereOptions {
  readonly radius?: Triple;
  readonly center?: Triple;
  readonly axis?: SolidAxis;
  /** Rings of points from pole to pole, both poles included. */
  readonly rows?: number;
  readonly columns?: number;
}

export function sphereGeometry(options: SphereOptions = {}): Geometry {
  const radius = options.radius ?? [1, 1, 1];
  const center = options.center ?? [0, 0, 0];
  const rows = count(options.rows ?? 13, 3, "sphere rows");
  const columns = count(options.columns ?? 24, 3, "sphere columns");
  positive(radius, "sphere radius");
  finite(center, "sphere center");
  const profile: [number, number][] = [];
  for (let row = 0; row < rows; row += 1) {
    const angle = Math.PI * (row / (rows - 1) - 0.5);
    const pole = row === 0 || row === rows - 1;
    profile.push([pole ? 0 : Math.cos(angle), Math.sin(angle)]);
  }
  return revolve({
    profile,
    columns,
    axis: options.axis ?? "y",
    center,
    scale: radius,
  });
}

export interface TubeOptions {
  /** Top radius, then bottom radius. Zero at one end makes a cone. */
  readonly radius?: readonly [number, number];
  readonly height?: number;
  readonly center?: Triple;
  readonly axis?: SolidAxis;
  /** Rings of points along the height, both ends included. */
  readonly rows?: number;
  readonly columns?: number;
  readonly caps?: boolean;
}

export function tubeGeometry(options: TubeOptions = {}): Geometry {
  const [top, bottom] = options.radius ?? [1, 1];
  const height = options.height ?? 1;
  const center = options.center ?? [0, 0, 0];
  const rows = count(options.rows ?? 2, 2, "tube rows");
  const columns = count(options.columns ?? 12, 3, "tube columns");
  positive([height], "tube height");
  finite([top, bottom], "tube radius");
  finite(center, "tube center");
  if (top < 0 || bottom < 0 || top + bottom === 0)
    geometryError(
      "solid-size",
      "tube radius must not be negative, and only one end may be zero",
    );
  const profile: [number, number][] = [];
  for (let row = 0; row < rows; row += 1) {
    const along = row / (rows - 1);
    profile.push([
      bottom * (1 - along) + top * along,
      height * (along - 0.5),
    ]);
  }
  return revolve({
    profile,
    columns,
    caps: options.caps ?? true,
    axis: options.axis ?? "y",
    center,
  });
}

export interface TorusOptions {
  /** Centre to the middle of the ring, then the ring's own thickness radius. */
  readonly radius?: readonly [number, number];
  readonly center?: Triple;
  readonly axis?: SolidAxis;
  /** Divisions along the ring. */
  readonly rows?: number;
  /** Divisions around the cross-section. */
  readonly columns?: number;
}

export function torusGeometry(options: TorusOptions = {}): Geometry {
  const [ring, section] = options.radius ?? [1, 0.5];
  const center = options.center ?? [0, 0, 0];
  const rows = count(options.rows ?? 24, 3, "torus rows");
  const columns = count(options.columns ?? 12, 3, "torus columns");
  positive([ring, section], "torus radius");
  finite(center, "torus center");
  if (section >= ring)
    geometryError(
      "solid-size",
      `torus cross-section radius (${section}) must be smaller than the ring radius (${ring}), or the solid passes through itself`,
    );
  const profile: [number, number][] = [];
  for (let step = 0; step < columns; step += 1) {
    const angle = (2 * Math.PI * step) / columns;
    profile.push([ring + section * Math.cos(angle), section * Math.sin(angle)]);
  }
  return revolve({
    profile,
    columns: rows,
    loop: true,
    axis: options.axis ?? "y",
    center,
  });
}

export interface GridOptions {
  /** Width along the plane's column axis, then depth along its row axis. */
  readonly size?: readonly [number, number];
  readonly center?: Triple;
  readonly plane?: GridPlane;
  /** Lines of points, so one more than the faces between them. */
  readonly rows?: number;
  readonly columns?: number;
}

/** An open sheet facing +Z (`xy`), +X (`yz`) or +Y (`zx`). Not a solid. */
export function gridGeometry(options: GridOptions = {}): Geometry {
  const size = options.size ?? [10, 10];
  const center = options.center ?? [0, 0, 0];
  const plane = options.plane ?? "zx";
  const rows = count(options.rows ?? 10, 2, "grid rows");
  const columns = count(options.columns ?? 10, 2, "grid columns");
  positive(size, "grid size");
  finite(center, "grid center");
  // Column axis, row axis. `zx` puts width on X, so it runs clockwise seen from
  // +Y and its faces are reversed to look up.
  const [across, along] = { xy: [0, 1], yz: [1, 2], zx: [0, 2] }[plane] as [
    number,
    number,
  ];
  const builder = new GeometryBuilder({ positionSize: 3 });
  for (let row = 0; row < rows; row += 1)
    for (let column = 0; column < columns; column += 1) {
      const point = [...center];
      point[across]! += size[0] * (column / (columns - 1) - 0.5);
      point[along]! += size[1] * (row / (rows - 1) - 0.5);
      builder.addPoints(point);
    }
  for (let row = 0; row < rows - 1; row += 1)
    for (let column = 0; column < columns - 1; column += 1) {
      const corner = row * columns + column;
      const face = [corner, corner + 1, corner + columns + 1, corner + columns];
      if (plane === "zx") face.reverse();
      builder.addPrimitive(face, { closed: true });
    }
  return builder.build();
}
