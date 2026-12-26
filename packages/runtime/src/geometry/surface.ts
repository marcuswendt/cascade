import type { Geometry } from "@cascade/contracts";

import { faceAreaVector, isFace, positionReader } from "./faces.js";
import { along, dot } from "./rebuild.js";
import { cross, unit } from "./vectors.js";

/** A place on a surface: a triangle's three vertices, with a weight for each. */
export interface SurfaceHit {
  readonly primitive: number;
  readonly vertices: readonly [number, number, number];
  readonly weights: readonly [number, number, number];
  readonly at: readonly number[];
  readonly distance: number;
}

export interface SurfaceSearch {
  /** Where a ray meets the surface, from either side; `way` has unit length. */
  cast(from: readonly number[], way: readonly number[], limit?: number, farthest?: boolean): SurfaceHit | undefined;
  /** The closest place on the surface. */
  nearest(from: readonly number[], limit?: number): SurfaceHit | undefined;
}

const LEAF = 2;
/** Slack against rounding, as a share of the surface's size and of a triangle's. */
const SLACK = 1e-9;

/**
 * Search the faces of a geometry by a tree of boxes. The tree halves a list of
 * triangles, so a node is a run of that list and its box sits at a heap index.
 */
export function surfaceSearch(geometry: Geometry, group?: Uint8Array): SurfaceSearch {
  const position = positionReader(geometry);
  const { vertexPoints } = geometry.topology;
  const place = (vertex: number): number[] => [0, 1, 2].map((axis) => position(vertexPoints[vertex]!, axis));
  const vertices: number[] = [];
  const faces: number[] = [];
  for (let primitive = 0; primitive < geometry.primitiveCount; primitive += 1) {
    if (!isFace(geometry, primitive) || (group && !group[primitive])) continue;
    for (const triangle of triangles(geometry, primitive, place)) {
      vertices.push(...triangle);
      faces.push(primitive);
    }
  }
  const places = new Float64Array(vertices.length * 3);
  vertices.forEach((vertex, index) => places.set(place(vertex), index * 3));
  const corner = (triangle: number, index: number): number[] => Array.from(places.subarray((triangle * 3 + index) * 3, (triangle * 3 + index) * 3 + 3));

  /** Each triangle's plane, whose distance rules most of them out: zero for one without area. */
  const planes = new Float64Array(faces.length * 3);
  faces.forEach((_, triangle) => {
    const a = corner(triangle, 0);
    planes.set(unit(cross(along(corner(triangle, 1), a, -1), along(corner(triangle, 2), a, -1))) ?? [0, 0, 0], triangle * 3);
  });

  const order = Int32Array.from(faces, (_, index) => index);
  const boxes = new Float64Array(6 * 2 ** (Math.ceil(Math.log2(Math.max(1, order.length / LEAF))) + 2));
  const middleOf = (triangle: number, axis: number): number => places[triangle * 9 + axis]! + places[triangle * 9 + 3 + axis]! + places[triangle * 9 + 6 + axis]!;
  const build = (node: number, from: number, to: number): void => {
    const box = boxes.subarray(node * 6, node * 6 + 6).fill(-Infinity);
    // Low sides are kept negated, so that both sides only ever grow.
    for (let slot = from; slot < to; slot += 1)
      for (let part = 0; part < 9; part += 1) {
        const value = places[order[slot]! * 9 + part]!;
        const axis = part % 3;
        if (-value > box[axis]!) box[axis] = -value;
        if (value > box[axis + 3]!) box[axis + 3] = value;
      }
    if (to - from <= LEAF) return;
    const spans = [0, 1, 2].map((axis) => box[axis]! + box[axis + 3]!);
    const widest = spans.indexOf(Math.max(...spans));
    order.subarray(from, to).sort((a, b) => middleOf(a, widest) - middleOf(b, widest) || a - b);
    const middle = (from + to) >> 1;
    build(node * 2, from, middle);
    build(node * 2 + 1, middle, to);
  };
  if (order.length > 0) build(1, 0, order.length);
  const slack = order.length > 0 ? SLACK * Math.max(...[0, 1, 2].map((axis) => boxes[6 + axis]! + boxes[9 + axis]!)) : 0;

  /** Visit the runs `reach` still allows, the more promising half first. */
  const search = (reach: (node: number) => number, allowed: (reached: number) => boolean, consider: (triangle: number) => void): void => {
    const visit = (node: number, from: number, to: number): void => {
      if (to - from <= LEAF) {
        for (let slot = from; slot < to; slot += 1) consider(order[slot]!);
        return;
      }
      const middle = (from + to) >> 1;
      const low = reach(node * 2);
      const high = reach(node * 2 + 1);
      if (low <= high && allowed(low)) visit(node * 2, from, middle);
      if (allowed(high)) visit(node * 2 + 1, middle, to);
      if (low > high && allowed(low)) visit(node * 2, from, middle);
    };
    if (order.length > 0 && allowed(reach(1))) visit(1, 0, order.length);
  };
  const found = new Float64Array(3);
  const hit = (triangle: number, weights: readonly [number, number, number], at: readonly number[], distance: number): SurfaceHit => ({
    primitive: faces[triangle]!,
    vertices: [vertices[triangle * 3]!, vertices[triangle * 3 + 1]!, vertices[triangle * 3 + 2]!],
    weights,
    at,
    distance,
  });

  return {
    cast(from, way, limit = Infinity, farthest = false) {
      let best: { triangle: number; weights: readonly [number, number, number]; distance: number } | undefined;
      /** Distance along the ray to a box, or below it by the exit when the farthest hit is wanted. */
      const reach = (node: number): number => {
        let enter = -slack;
        let leave = limit + slack;
        for (let axis = 0; axis < 3; axis += 1) {
          const low = -boxes[node * 6 + axis]! - slack - from[axis]!;
          const high = boxes[node * 6 + axis + 3]! + slack - from[axis]!;
          if (way[axis] === 0) {
            if (low > 0 || high < 0) return Infinity;
            continue;
          }
          const [one, other] = [low / way[axis]!, high / way[axis]!];
          enter = Math.max(enter, Math.min(one, other));
          leave = Math.min(leave, Math.max(one, other));
        }
        return enter > leave ? Infinity : farthest ? -leave : enter;
      };
      const allowed = (reached: number): boolean => reached < Infinity && (!best || (farthest ? -reached >= best.distance : reached <= best.distance));
      search(reach, allowed, (triangle) => {
        const a = corner(triangle, 0);
        const ab = along(corner(triangle, 1), a, -1);
        const ac = along(corner(triangle, 2), a, -1);
        const p = cross(way, ac);
        const det = dot(ab, p);
        // Edge on, or without area.
        if (Math.abs(det) <= 1e-12 * Math.hypot(...ab) * Math.hypot(...ac)) return;
        const start = along(from, a, -1);
        const v = dot(start, p) / det;
        const q = cross(start, ab);
        const w = dot(way, q) / det;
        if (v < -SLACK || w < -SLACK || v + w > 1 + SLACK) return;
        const distance = dot(ac, q) / det;
        if (distance < -slack || distance > limit) return;
        if (best && (farthest ? distance <= best.distance : distance >= best.distance)) return;
        best = { triangle, weights: [1 - v - w, v, w], distance: Math.max(0, distance) };
      });
      return best && hit(best.triangle, best.weights, along(from, way, best.distance), best.distance);
    },
    nearest(from, limit = Infinity) {
      let best = -1;
      let least = limit * limit;
      const weights: [number, number, number] = [0, 0, 0];
      const reach = (node: number): number => {
        let sum = 0;
        for (let axis = 0; axis < 3; axis += 1) {
          const outside = Math.max(0, -boxes[node * 6 + axis]! - from[axis]!, from[axis]! - boxes[node * 6 + axis + 3]!);
          sum += outside * outside;
        }
        return sum;
      };
      search(reach, (reached) => reached <= least, (triangle) => {
        let off = 0;
        for (let axis = 0; axis < 3; axis += 1) off += (from[axis]! - places[triangle * 9 + axis]!) * planes[triangle * 3 + axis]!;
        if (off * off > least) return;
        const distance = closest(places, triangle * 9, from, found);
        if (best < 0 ? distance > least : distance >= least) return;
        least = distance;
        best = triangle;
        [weights[0], weights[1], weights[2]] = [found[0]!, found[1]!, found[2]!];
      });
      if (best < 0) return undefined;
      const at = weights.reduce((sum, weight, index) => along(sum, corner(best, index), weight), [0, 0, 0] as number[]);
      return hit(best, weights, at, Math.sqrt(least));
    },
  };
}

/**
 * The squared distance to a triangle whose nine numbers start at `t`, and in
 * `out` a weight per corner for the nearest place. Plain numbers throughout:
 * a search calls this up to thousands of times for one point.
 */
function closest(places: Float64Array, t: number, from: readonly number[], out: Float64Array): number {
  const ax = places[t]! - from[0]!;
  const ay = places[t + 1]! - from[1]!;
  const az = places[t + 2]! - from[2]!;
  const abx = places[t + 3]! - places[t]!;
  const aby = places[t + 4]! - places[t + 1]!;
  const abz = places[t + 5]! - places[t + 2]!;
  const acx = places[t + 6]! - places[t]!;
  const acy = places[t + 7]! - places[t + 1]!;
  const acz = places[t + 8]! - places[t + 2]!;
  const aa = abx * abx + aby * aby + abz * abz;
  const mixed = abx * acx + aby * acy + abz * acz;
  const cc = acx * acx + acy * acy + acz * acz;
  const d = -(ax * abx + ay * aby + az * abz);
  const e = -(ax * acx + ay * acy + az * acz);
  const away = (v: number, w: number): number => {
    const x = ax + abx * v + acx * w;
    const y = ay + aby * v + acy * w;
    const z = az + abz * v + acz * w;
    return x * x + y * y + z * z;
  };
  const share = (value: number): number => (value > 0 ? Math.min(1, value) : 0);
  const area = aa * cc - mixed * mixed;
  let v = (cc * d - mixed * e) / area;
  let w = (aa * e - mixed * d) / area;
  if (!(area > 0 && v >= 0 && w >= 0 && v + w <= 1)) {
    // Outside, so on one of the three sides; a flat triangle is only its sides.
    const onB = share(d / aa);
    const onC = share(e / cc);
    const between = share((e - d + aa - mixed) / (aa - 2 * mixed + cc));
    const [toB, toC, toBetween] = [away(onB, 0), away(0, onC), away(1 - between, between)];
    v = toB <= toC && toB <= toBetween ? onB : toC <= toBetween ? 0 : 1 - between;
    w = toB <= toC && toB <= toBetween ? 0 : toC <= toBetween ? onC : between;
  }
  out[0] = 1 - v - w;
  out[1] = v;
  out[2] = w;
  return away(v, w);
}

/**
 * A face as triangles of its vertices, by cutting ears, so a concave outline is
 * not overfilled. `every` keeps the ones without area, so that each vertex is used.
 */
export function triangles(geometry: Geometry, primitive: number, place: (vertex: number) => number[], every = false): number[][] {
  const { offsets } = geometry.topology;
  const start = offsets[primitive]!;
  const left = Array.from({ length: offsets[primitive + 1]! - start }, (_, index) => start + index);
  if (left.length === 3) return [left];
  const normal = faceAreaVector(geometry, primitive, positionReader(geometry));
  const places = left.map(place);
  const turn = (a: number, b: number, c: number): number => {
    const [p, q, r] = [places[a - start]!, places[b - start]!, places[c - start]!];
    return dot(cross(along(q, p, -1), along(r, p, -1)), normal);
  };
  const same = (a: number, b: number): boolean => places[a - start]!.every((value, axis) => value === places[b - start]![axis]!);
  const bend = (index: number): number => Math.abs(turn(left[(index + left.length - 1) % left.length]!, left[index]!, left[(index + 1) % left.length]!));
  const result: number[][] = [];
  while (left.length > 3) {
    const { length } = left;
    const ear = left.findIndex((b, index) => {
      const [a, c] = [left[(index + length - 1) % length]!, left[(index + 1) % length]!];
      return turn(a, b, c) > 0 && left.every((other) => [a, b, c].some((own) => same(own, other)) || turn(a, b, other) < 0 || turn(b, c, other) < 0 || turn(c, a, other) < 0);
    });
    // A straight corner is no ear; when only those are left, drop the straightest.
    const at = ear >= 0 ? ear : left.reduce((best, _, index) => (bend(index) < bend(best) ? index : best), 0);
    if (ear >= 0 || every) result.push([left[(at + length - 1) % length]!, left[at]!, left[(at + 1) % length]!]);
    left.splice(at, 1);
  }
  result.push(left);
  return result;
}
