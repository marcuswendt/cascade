import { createGeometry, POSITION_ATTRIBUTE, type Geometry } from "@cascade/contracts";

import { geometryError, numericAttribute } from "./attributes.js";
import { PLACING_ATTRIBUTES } from "./copy3d.js";
import { primitiveKind, primitivePoints } from "./primitives.js";
import { along, dot, Rebuild, whole } from "./rebuild.js";
import { cross, unit } from "./vectors.js";

export interface SweepOptions {
  /** What is swept: the second geometry, a circle or a flat line. */
  readonly shape?: "section" | "round" | "ribbon";
  /** The circle's radius, and half the ribbon's width. */
  readonly radius?: number;
  /** Faces around the circle or across the ribbon. */
  readonly columns?: number;
  /** Size of every section, times the curve's `pscale`. */
  readonly scale?: number;
  /** Degrees every section is turned about the curve. */
  readonly roll?: number;
  /** Degrees added from the start of the curve to its end, by distance. */
  readonly twist?: number;
  /** Which way +Y of the first section points; zero follows the curve's own bend. */
  readonly up?: readonly number[];
  /** Widen a section in a corner, so the sides keep their thickness. */
  readonly stretch?: boolean;
  /** Close both ends of an open curve swept with a closed section. */
  readonly endCaps?: boolean;
  readonly reverse?: boolean;
  /** A primitive group for the caps; an empty name makes none. */
  readonly capGroup?: string;
}

/** One line of a section: columns into the section's points. */
interface Profile {
  readonly primitive: number;
  readonly columns: readonly number[];
  readonly start: number;
  readonly closed: boolean;
  readonly flip: boolean;
}

/** A section's place on the curve: its axes, already scaled, and its origin. */
interface Frame {
  readonly point: number;
  readonly vertex: number;
  readonly origin: readonly number[];
  readonly x: readonly number[];
  readonly y: readonly number[];
  readonly z: readonly number[];
  /** No size: the section is a single point. */
  readonly tip: boolean;
}

const MAX_STRETCH = 10;

/**
 * Sweep a cross section along curves. The section lies in the XY plane around
 * the origin; its +Z goes along the curve. Sections turn no more than the curve
 * does, and on a closed curve the turn left over is spread along it, so the
 * ends meet. Attributes come from both: the section's win, and those that place
 * a section (`pscale`, `N`, `up` and so on) stay behind.
 */
export function sweepGeometry(spine: Geometry, section: Geometry | undefined, options: SweepOptions = {}): Geometry {
  const { shape = "round", radius = 0.1, columns = 8, scale = 1, roll = 0, twist = 0, up = [0, 0, 0], stretch = true, endCaps = true, reverse = false, capGroup } = options;
  if (![radius, scale, roll, twist, ...up].every(Number.isFinite)) geometryError("sweep-number", "Radius, Scale, Roll, Twist and Up must be finite");
  const least = shape === "round" ? 3 : 1;
  if (shape !== "section" && (!Number.isSafeInteger(columns) || columns < least))
    geometryError("sweep-columns", `Columns must be a whole number of at least ${least}; got ${columns}`);
  const drawn = shape === "section" ? section : undefined;
  const result = new Rebuild(spine, 3);
  // The same elements again, naming their sources in the section.
  const other = drawn && new Rebuild(drawn, 3);
  if (capGroup) result.group(capGroup);
  const size = shape !== "section" && radius === 0 ? 0 : scale;

  const places: number[][] = [];
  const profiles: Profile[] = [];
  if (other) {
    for (let point = 0; point < drawn.pointCount; point += 1) places.push(other.at(point));
    for (let primitive = 0; primitive < drawn.primitiveCount; primitive += 1) {
      requirePoly(drawn, primitive, "cross section");
      const line = [...primitivePoints(drawn, primitive)];
      const closed = drawn.topology.closed[primitive] === 1 && line.length > 2;
      if (line.length < 2) continue;
      const area = line.reduce((sum, point, index) => {
        const [a, b] = [places[point]!, places[line[(index + 1) % line.length]!]!];
        return sum + a[0]! * b[1]! - a[1]! * b[0]!;
      }, 0);
      profiles.push({ primitive, columns: line, start: drawn.topology.offsets[primitive]!, closed, flip: closed ? area < 0 : true });
    }
  } else if (shape !== "section") {
    const count = shape === "round" ? columns : columns + 1;
    for (let column = 0; column < count; column += 1) {
      const angle = (column / columns) * Math.PI * 2;
      places.push(shape === "round" ? [Math.cos(angle) * radius, Math.sin(angle) * radius, 0] : [((column / columns) * 2 - 1) * radius, 0, 0]);
    }
    profiles.push({ primitive: 0, columns: places.map((_, column) => column), start: 0, closed: shape === "round", flip: shape !== "round" });
  }

  const sizes = numericAttribute(spine.point.pscale, "point.pscale", [1]);
  for (let primitive = 0; primitive < spine.primitiveCount; primitive += 1) {
    requirePoly(spine, primitive, "curve");
    const line = distinct(result, spine, primitive);
    if (line.points.length < 2) continue;
    const frames = framesAlong(result, line, { up, roll, twist, stretch, sizeAt: (point) => size * (sizes ? sizes.data[point]! : 1) });
    const rings = frames.map(({ point, origin, x, y, z, tip }) => {
      const add = (at: readonly number[], column: number): number => {
        other?.addPoint(at, whole(column));
        return result.addPoint(at, whole(point));
      };
      if (tip) {
        const only = add(origin, 0);
        return places.map(() => only);
      }
      return places.map(([px, py, pz], column) => add(along(along(along(origin, x, px!), y, py!), z, pz!), column));
    });

    for (const profile of profiles) {
      const count = profile.columns.length;
      const add = (corners: readonly (readonly [row: number, column: number])[], cap: boolean): void => {
        const order = profile.flip !== reverse ? [...corners].reverse() : corners;
        const points = order.map(([row, column]) => rings[row]![profile.columns[column]!]!);
        result.addPrimitive(primitive, points, order.map(([row]) => whole(frames[row]!.vertex)), cap ? capGroup : undefined, true);
        other?.addPrimitive(profile.primitive, points, order.map(([, column]) => whole(profile.start + column)), undefined, true);
      };
      const rows = frames.length;
      for (let row = 0; row < (line.closed ? rows : rows - 1); row += 1) {
        const next = (row + 1) % rows;
        const [near, far] = [frames[row]!.tip, frames[next]!.tip];
        if (near && far) continue;
        for (let column = 0; column < (profile.closed ? count : count - 1); column += 1) {
          const after = (column + 1) % count;
          if (near) add([[row, column], [next, after], [next, column]], false);
          else if (far) add([[row, column], [row, after], [next, column]], false);
          else add([[row, column], [row, after], [next, after], [next, column]], false);
        }
      }
      if (!endCaps || line.closed || !profile.closed) continue;
      const around = profile.columns.map((_, column) => column);
      if (!frames[0]!.tip) add(around.map((column) => [0, column] as const).reverse(), true);
      if (!frames[rows - 1]!.tip) add(around.map((column) => [rows - 1, column] as const), true);
    }
  }

  const swept = result.build(["N", ...PLACING_ATTRIBUTES]);
  if (!other) return swept;
  const across = other.build(["N"]);
  return createGeometry({
    ...swept,
    point: { ...swept.point, ...across.point, [POSITION_ATTRIBUTE]: swept.point[POSITION_ATTRIBUTE]! },
    vertex: { ...swept.vertex, ...across.vertex },
    primitive: { ...swept.primitive, ...across.primitive },
    detail: { ...swept.detail, ...across.detail },
    pointGroups: { ...swept.pointGroups, ...across.pointGroups },
    primitiveGroups: { ...across.primitiveGroups, ...swept.primitiveGroups },
  });
}

function requirePoly(geometry: Geometry, primitive: number, what: string): void {
  const kind = primitiveKind(geometry, primitive);
  if (kind !== "poly") geometryError("sweep-kind", `primitive ${primitive} of the ${what} is a ${kind}; Sweep takes polygons and polylines, so resample curves first`);
}

interface Line {
  readonly points: readonly number[];
  readonly vertices: readonly number[];
  readonly closed: boolean;
}

/** A curve without points that repeat the place of the one before, which give no direction. */
function distinct(result: Rebuild, geometry: Geometry, primitive: number): Line {
  const points: number[] = [];
  const vertices: number[] = [];
  const same = (a: number, b: number): boolean => Math.hypot(...along(result.at(a), result.at(b), -1)) === 0;
  let vertex = geometry.topology.offsets[primitive]!;
  for (const point of primitivePoints(geometry, primitive)) {
    if (points.length === 0 || !same(point, points[points.length - 1]!)) {
      points.push(point);
      vertices.push(vertex);
    }
    vertex += 1;
  }
  const closed = geometry.topology.closed[primitive] === 1;
  while (closed && points.length > 1 && same(points[0]!, points[points.length - 1]!)) {
    points.pop();
    vertices.pop();
  }
  return { points, vertices, closed: closed && points.length > 2 };
}

interface FrameOptions {
  readonly up: readonly number[];
  readonly roll: number;
  readonly twist: number;
  readonly stretch: boolean;
  readonly sizeAt: (point: number) => number;
}

function framesAlong(result: Rebuild, { points, vertices, closed }: Line, { up, roll, twist, stretch, sizeAt }: FrameOptions): Frame[] {
  const places = points.map((point) => result.at(point));
  const count = places.length;
  const edges = Array.from({ length: closed ? count : count - 1 }, (_, edge) => along(places[(edge + 1) % count]!, places[edge]!, -1));
  const directions = edges.map((edge) => unit(edge)!);
  const travelled = [0];
  for (const edge of edges) travelled.push(travelled[travelled.length - 1]! + Math.hypot(...edge));
  const total = travelled[travelled.length - 1]!;

  // A curve that doubles straight back has no direction between its two edges.
  const before = (row: number): number[] => directions[row > 0 ? row - 1 : closed ? count - 1 : 0]!;
  const after = (row: number): number[] => directions[Math.min(row, directions.length - 1)]!;
  const tangents = places.map((_, row) => {
    const sum = along(before(row), after(row), 1);
    return Math.hypot(...sum) > 1e-9 ? unit(sum)! : before(row);
  });

  // Carry +Y along the curve by two reflections per edge (Wang et al., 2008), which turns it no more than the curve does.
  const ups = [square(startingUp(up, directions, tangents[0]!), tangents[0]!)!];
  const carry = (from: number, to: number): number[] => {
    const over = reflect(ups[from]!, edges[from]!);
    const tangent = reflect(tangents[from]!, edges[from]!);
    const carried = reflect(over, along(tangents[to]!, tangent, -1));
    return square(carried, tangents[to]!) ?? square(anyAcross(tangents[to]!), tangents[to]!)!;
  };
  for (let row = 1; row < count; row += 1) ups.push(carry(row - 1, row));
  let left = 0;
  if (closed) {
    const back = carry(count - 1, 0);
    left = Math.atan2(dot(cross(back, ups[0]!), tangents[0]!), dot(back, ups[0]!));
  }

  return places.map((origin, row) => {
    const z = tangents[row]!;
    const share = travelled[row]! / total;
    const angle = ((roll + twist * share) * Math.PI) / 180 + left * share;
    const side = cross(ups[row]!, z);
    // About the tangent, +X towards +Y.
    let x = along(side.map((part) => part * Math.cos(angle)), ups[row]!, Math.sin(angle));
    let y = along(ups[row]!.map((part) => part * Math.cos(angle)), side, -Math.sin(angle));
    const bend = unit(along(after(row), before(row), -1));
    const half = Math.hypot(...along(after(row), before(row), 1)) / 2;
    if (stretch && bend && half > 1e-9) {
      const more = Math.min(1 / half, MAX_STRETCH) - 1;
      x = along(x, bend, dot(x, bend) * more);
      y = along(y, bend, dot(y, bend) * more);
    }
    const size = sizeAt(points[row]!);
    const sized = (axis: readonly number[]): number[] => axis.map((part) => part * size);
    return { point: points[row]!, vertex: vertices[row]!, origin, x: sized(x), y: sized(y), z: sized(z), tip: size === 0 };
  });
}

/** The given direction, or the way the curve's own bends face, or an axis across a straight one. */
function startingUp(up: readonly number[], directions: readonly number[][], tangent: readonly number[]): readonly number[] {
  if (Math.hypot(...up) > 0) {
    if (!square(up, tangent)) geometryError("sweep-up", "Up runs along the start of the curve; give a direction across it, or 0, 0, 0 for automatic");
    return up;
  }
  let normal = [0, 0, 0];
  for (let edge = 1; edge < directions.length; edge += 1) {
    const turn = cross(directions[edge - 1]!, directions[edge]!);
    // A wave bends both ways about one normal.
    normal = along(normal, turn, dot(turn, normal) < 0 ? -1 : 1);
  }
  // Always the same side, so a curve that moves does not turn its sections over.
  const widest = normal.reduce((best, part) => (Math.abs(part) > Math.abs(best) + 1e-9 ? part : best), 0);
  if (widest < 0) normal = normal.map((part) => -part);
  return Math.hypot(...normal) > 1e-6 && square(normal, tangent) ? normal : anyAcross(tangent);
}

const anyAcross = (tangent: readonly number[]): number[] => (Math.abs(tangent[1]!) < 0.99 ? [0, 1, 0] : [0, 0, 1]);

/** The part of `direction` across `tangent`, unit length; undefined when there is none. */
function square(direction: readonly number[], tangent: readonly number[]): number[] | undefined {
  const across = along(direction, tangent, -dot(direction, tangent));
  return Math.hypot(...across) > 1e-6 * Math.hypot(...direction) ? unit(across) : undefined;
}

function reflect(vector: readonly number[], across: readonly number[]): number[] {
  const length = dot(across, across);
  return length > 1e-24 ? along(vector, across, (-2 * dot(across, vector)) / length) : [...vector];
}
