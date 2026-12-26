import { attributeArrayFrom, createGeometry, POSITION_ATTRIBUTE, PRIMITIVE_KINDS, type AttributeSet, type Geometry, type Groups } from "@cascade/contracts";

import { geometryError, removeAttribute, setAttribute } from "./attributes.js";
import { interpolate, nearer, type Sources } from "./blend.js";
import { positionReader } from "./faces.js";
import { loosePointMask } from "./primitives.js";
import { gatherVolumes, volumeReader } from "./volumes.js";

/** Where a new element's attributes come from: `a` at u = 0 to `b` at u = 1. */
export interface Blend {
  readonly a: number;
  readonly b: number;
  readonly u: number;
}

export const whole = (element: number): Blend => ({ a: element, b: element, u: 0 });

/**
 * A new geometry made out of the elements of an old one. Every new point,
 * vertex and primitive names its source, and attributes and groups follow
 * from that, so an operation only has to say what goes where.
 */
export class Rebuild {
  private readonly position: number[] = [];
  private readonly points: Blend[] = [];
  private readonly keep: boolean[] = [];
  private readonly vertices: Blend[] = [];
  private readonly vertexPoints: number[] = [];
  private readonly offsets: number[] = [0];
  private readonly primitives: number[] = [];
  private readonly closed: number[] = [];
  private readonly made: Record<string, number[]> = {};
  private readonly read: (point: number, axis: number) => number;

  constructor(private readonly source: Geometry, private readonly size: number) {
    this.read = positionReader(source);
  }

  get primitiveCount(): number {
    return this.primitives.length;
  }

  /** The source's points under their own numbers. A loose one stays, unless `drop` says so. */
  addSourcePoints(drop?: (point: number) => boolean): void {
    const loose = loosePointMask(this.source);
    for (let point = 0; point < this.source.pointCount; point += 1)
      this.addPoint(this.at(point), whole(point), loose[point] === 1 && !drop?.(point));
  }

  /** Only the source's points that no primitive uses. */
  addLoosePoints(keep: (point: number) => boolean): void {
    loosePointMask(this.source).forEach((loose, point) => {
      if (loose === 1 && keep(point)) this.addPoint(this.at(point), whole(point), true);
    });
  }

  /** Where a new point is; the third axis of a flat geometry is zero. */
  positionOf(made: number): number[] {
    return [0, 1, 2].map((axis) => (axis < this.size ? this.position[made * this.size + axis]! : 0));
  }

  /** What a new point was made from. */
  sourceOf(made: number): Blend {
    return this.points[made]!;
  }

  /** Where a point of the source is. */
  at(point: number): number[] {
    return [this.read(point, 0), this.read(point, 1), this.read(point, 2)];
  }

  /** Without `keep`, a point no primitive uses in the end is left out. */
  addPoint(position: readonly number[], from: Blend, keep = false): number {
    for (let axis = 0; axis < this.size; axis += 1) this.position.push(position[axis]!);
    this.keep.push(keep);
    return this.points.push(from) - 1;
  }

  /** `primitive` gives the attributes, groups and kind, and whether it is closed unless `closed` says. */
  addPrimitive(primitive: number, points: readonly number[], vertices: readonly Blend[], group?: string, closed = this.source.topology.closed[primitive] === 1): void {
    this.closed.push(closed ? 1 : 0);
    points.forEach((point, index) => {
      this.vertexPoints.push(point);
      this.vertices.push(vertices[index]!);
    });
    this.offsets.push(this.vertexPoints.length);
    const index = this.primitives.push(primitive) - 1;
    if (group) this.group(group).push(index);
  }

  /** The members of a primitive group being made. It replaces one of its name. */
  group(name: string): number[] {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
      geometryError("group-name", `"${name}" is not a group name; use letters, digits and _, not starting with a digit`);
    return (this.made[name] ??= []);
  }

  /** `stale` names attributes the operation made meaningless. */
  build(stale: readonly string[] = []): Geometry {
    const { source, size } = this;
    const used = this.keep.slice();
    for (const point of this.vertexPoints) used[point] = true;
    const renumbered = new Int32Array(used.length);
    const kept: number[] = [];
    used.forEach((use, point) => {
      if (use) renumbered[point] = kept.push(point) - 1;
    });
    const position = new Float64Array(kept.length * size);
    kept.forEach((point, index) => {
      for (let axis = 0; axis < size; axis += 1) position[index * size + axis] = this.position[point * size + axis]!;
    });
    const points = columns(kept.map((point) => this.points[point]!));
    const vertices = columns(this.vertices);
    const primitives = columns(this.primitives.map(whole));
    const { kinds } = source.topology;
    const poly = PRIMITIVE_KINDS.indexOf("poly");
    const storage = source.point[POSITION_ATTRIBUTE]?.storage === "f32" ? "f32" : "f64";
    const attributes = (set: AttributeSet, from: Sources): AttributeSet =>
      Object.fromEntries(Object.entries(set)
        .filter(([name]) => !stale.includes(name))
        .map(([name, attribute]) => [name, interpolate(attribute, from)]));
    const groups = (set: Groups, from: Sources): Record<string, Uint8Array> =>
      Object.fromEntries(Object.entries(set).map(([name, mask]) => [name, Uint8Array.from(from.a, (_, index) => mask[nearer(from, index)]!)]));

    const primitiveGroups = groups(source.primitiveGroups, primitives);
    for (const [name, members] of Object.entries(this.made)) {
      const mask = (primitiveGroups[name] = new Uint8Array(this.primitives.length));
      for (const member of members) mask[member] = 1;
    }
    return createGeometry({
      pointCount: kept.length,
      point: { ...attributes(source.point, points), [POSITION_ATTRIBUTE]: { storage, size, data: attributeArrayFrom(storage, position) } },
      vertex: attributes(source.vertex, vertices),
      primitive: attributes(source.primitive, primitives),
      detail: source.detail,
      topology: {
        vertexPoints: Int32Array.from(this.vertexPoints, (point) => renumbered[point]!),
        offsets: Int32Array.from(this.offsets),
        kinds: Uint8Array.from(this.primitives, (primitive) => kinds[primitive] ?? poly),
        closed: Uint8Array.from(this.closed),
      },
      pointGroups: groups(source.pointGroups, points),
      primitiveGroups,
      volumes: gatherVolumes(volumeReader(source), this.primitives),
    });
  }
}

const columns = (blends: readonly Blend[]): Sources => ({
  a: Int32Array.from(blends, ({ a }) => a),
  b: Int32Array.from(blends, ({ b }) => b),
  u: Float64Array.from(blends, ({ u }) => u),
});

export const dot = (a: readonly number[], b: readonly number[]): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;

/** `a` plus `b` times `by`. */
export const along = (a: readonly number[], b: readonly number[], by: number): number[] => a.map((value, axis) => value + b[axis]! * by);

/**
 * The same geometry with its points elsewhere. Always 3D, and without `N`,
 * because the surface it described is gone.
 */
export function movePoints(geometry: Geometry, place: (point: number) => readonly number[]): Geometry {
  const places = new Float64Array(geometry.pointCount * 3);
  for (let point = 0; point < geometry.pointCount; point += 1) places.set(place(point), point * 3);
  const storage = geometry.point[POSITION_ATTRIBUTE]?.storage === "f32" ? "f32" : "f64";
  let result = setAttribute(geometry, "point", POSITION_ATTRIBUTE, { storage, size: 3, data: attributeArrayFrom(storage, places) });
  for (const level of ["point", "vertex", "primitive"] as const) if (result[level].N) result = removeAttribute(result, level, "N");
  return result;
}

export interface PlaneOptions {
  readonly origin?: readonly number[];
  /** The way the plane faces; any length above zero. */
  readonly direction?: readonly number[];
  /** Moves the plane along its direction. */
  readonly distance?: number;
}

/** A plane as a unit normal and its distance from the world's origin. */
export function planeOf({ origin = [0, 0, 0], direction = [0, 1, 0], distance = 0 }: PlaneOptions): { normal: number[]; offset: number } {
  const length = Math.hypot(...direction);
  if (!(length > 0) || !Number.isFinite(length)) geometryError("plane-direction", "Direction must have a length above zero");
  if (![...origin, distance].every(Number.isFinite)) geometryError("plane-origin", "Origin and Distance must be finite");
  const normal = direction.map((value) => value / length);
  return { normal, offset: dot(normal, origin) + distance };
}
