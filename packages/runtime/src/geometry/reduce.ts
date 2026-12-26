import type { Geometry } from "@cascade/contracts";

import { geometryError } from "./attributes.js";
import { FIXED, TriangleMesh } from "./triangleMesh.js";
import { cross, unit } from "./vectors.js";

export interface ReduceOptions {
  /** Triangles to keep. Without it, `percent` decides. */
  readonly count?: number;
  /** Share of the triangles to keep, 0 to 100. */
  readonly percent?: number;
  /** Leave open edges exactly as they are. */
  readonly holdBoundary?: boolean;
  /** Hold the lines where groups, primitive attributes or vertex attributes change. */
  readonly seams?: boolean;
  /** A primitive mask: only these faces are reduced. */
  readonly group?: Uint8Array;
}

/** How much more leaving a line costs than leaving a face. */
const LINE_WEIGHT = 10;
/** A pull to the middle of the edge that only counts where the surface is flat. */
const PULL = 1e-6;
/** Numbers in a quadric: the upper half of a symmetric 3 by 3, a vector and a constant. */
const TERMS = 10;

/**
 * Merge edges, the least noticeable first, until few enough triangles are
 * left (Garland and Heckbert's quadric error). Each point keeps the planes of
 * the triangles it stands for, and moves to where it is closest to all of
 * them. It stops early when no edge can go without breaking the surface.
 */
export function reduceGeometry(geometry: Geometry, options: ReduceOptions = {}): Geometry {
  const { count, percent = 50, holdBoundary = false, seams = true, group } = options;
  if (count !== undefined && (!Number.isSafeInteger(count) || count < 0)) geometryError("reduce-count", `Triangles must be a whole number of at least 0; got ${count}`);
  if (!(percent >= 0 && percent <= 100)) geometryError("reduce-percent", `Percent must be from 0 to 100; got ${percent}`);
  const mesh = new TriangleMesh(geometry, { group, seams });
  const target = count ?? Math.round((mesh.count * percent) / 100);
  if (holdBoundary) for (const [a, b] of mesh.edges()) if (mesh.isLine(a, b) && mesh.facesOn(a, b).length === 1) mesh.state[a] = mesh.state[b] = FIXED;

  // Measured from the middle, so that a shape far from the origin loses no precision.
  const middle = [0, 1, 2].map((axis) => {
    let [low, high] = [Infinity, -Infinity];
    for (let index = axis; index < mesh.at.length; index += 3) [low, high] = [Math.min(low, mesh.at[index]!), Math.max(high, mesh.at[index]!)];
    return (low + high) / 2;
  });
  const placeOf = (point: number): number[] => mesh.place(point).map((value, axis) => value - middle[axis]!);
  const quadrics = new Float64Array(geometry.pointCount * TERMS);
  const addPlane = (point: number, [x, y, z]: readonly number[], through: readonly number[], weight: number): void => {
    const d = -(x! * through[0]! + y! * through[1]! + z! * through[2]!);
    [x! * x!, x! * y!, x! * z!, y! * y!, y! * z!, z! * z!, x! * d, y! * d, z! * d, d * d].forEach((term, index) => {
      quadrics[point * TERMS + index]! += term * weight;
    });
  };
  for (let triangle = 0; triangle * 3 < mesh.corners.length; triangle += 1) {
    const points = mesh.corners.slice(triangle * 3, triangle * 3 + 3);
    const [a, b, c] = points.map(placeOf) as [number[], number[], number[]];
    const area = cross(b.map((value, axis) => value - a[axis]!), c.map((value, axis) => value - a[axis]!));
    const normal = unit(area);
    if (!normal) continue;
    for (const point of points) addPlane(point, normal, a, Math.hypot(...area) / 2);
    // A line is held by a plane that stands on the triangle along it.
    points.forEach((from, corner) => {
      const to = points[(corner + 1) % 3]!;
      if (!mesh.isLine(from, to)) return;
      const start = placeOf(from);
      const edge = placeOf(to).map((value, axis) => value - start[axis]!);
      const wall = unit(cross(edge, normal));
      if (wall) for (const point of [from, to]) addPlane(point, wall, start, LINE_WEIGHT * (edge[0]! ** 2 + edge[1]! ** 2 + edge[2]! ** 2));
    });
  }

  const sum = new Float64Array(TERMS);
  const errorAt = ([x, y, z]: readonly number[]): number =>
    x! * (sum[0]! * x! + 2 * (sum[1]! * y! + sum[2]! * z! + sum[6]!)) + y! * (sum[3]! * y! + 2 * (sum[4]! * z! + sum[7]!)) + z! * (sum[5]! * z! + 2 * sum[8]!) + sum[9]!;
  /** Where an edge would merge, and what that costs. */
  const plan = (a: number, b: number, meeting: number): { place: number[]; cost: number } => {
    for (let term = 0; term < TERMS; term += 1) sum[term] = quadrics[a * TERMS + term]! + quadrics[b * TERMS + term]!;
    const [from, to] = [placeOf(a), placeOf(b)];
    const centre = from.map((value, axis) => (value + to[axis]!) / 2);
    const pull = PULL * (sum[0]! + sum[3]! + sum[5]!);
    const length = mesh.distance(a, b);
    const away = (place: readonly number[]): number => (place[0]! - centre[0]!) ** 2 + (place[1]! - centre[1]!) ** 2 + (place[2]! - centre[2]!) ** 2;
    let place = meeting === a ? from : to;
    if (meeting < 0) {
      // Again from its own answer, which leaves nothing of the pull where the surface decides.
      let best = lowest(sum, pull, centre);
      for (let again = 0; best && again < 2; again += 1) best = lowest(sum, pull, best);
      place = best && away(best) <= length * length ? best : [centre, from, to].reduce((least, other) => (errorAt(other) < errorAt(least) ? other : least));
    }
    return { place, cost: Math.max(0, errorAt(place)) + pull * (away(place) + length * length) };
  };

  const age = new Int32Array(geometry.pointCount);
  const queue = costQueue();
  const consider = (a: number, b: number): void => {
    const meeting = mesh.meeting(a, b);
    if (meeting !== undefined) queue.push(plan(a, b, meeting).cost, a, b, age[a]! + age[b]!);
  };
  // A refused edge may be fine once its surroundings have changed, so go round until none is.
  for (let before = Infinity; mesh.count > target && mesh.count < before; ) {
    before = mesh.count;
    for (const [a, b] of mesh.edges()) consider(a, b);
    for (let next = queue.pop(); next && mesh.count > target; next = queue.pop()) {
      const { a, b, stamp } = next;
      if (mesh.around[a]!.length === 0 || mesh.around[b]!.length === 0 || age[a]! + age[b]! !== stamp) continue;
      const meeting = mesh.meeting(a, b);
      if (meeting === undefined) continue;
      const place = plan(a, b, meeting).place.map((value, axis) => value + middle[axis]!);
      const [keep, gone] = meeting === a ? [a, b] : [b, a];
      // The very numbers it had, or a corner that stays would drift.
      const to = meeting < 0 ? place : mesh.place(keep);
      if (!mesh.canMove(keep, to, gone) || !mesh.canMove(gone, to, keep)) continue;
      mesh.merge(keep, gone, to);
      for (let term = 0; term < TERMS; term += 1) quadrics[keep * TERMS + term]! += quadrics[gone * TERMS + term]!;
      age[keep]! += age[gone]! + 1;
      for (const other of mesh.neighbours(keep)) consider(keep, other);
    }
    queue.clear();
  }
  return mesh.build();
}

/** Where a quadric with a pull to `centre` is lowest. */
function lowest(q: Float64Array, pull: number, centre: readonly number[]): number[] | undefined {
  const [a, b, c, d, e, f] = [q[0]! + pull, q[1]!, q[2]!, q[3]! + pull, q[4]!, q[5]! + pull];
  const [x, y, z] = [6, 7, 8].map((term, axis) => pull * centre[axis]! - q[term]!) as [number, number, number];
  const [i, j, k] = [d * f - e * e, c * e - b * f, b * e - c * d];
  const det = a * i + b * j + c * k;
  if (!(det > 0)) return undefined;
  const l = b * c - a * e;
  return [(i * x + j * y + k * z) / det, (j * x + (a * f - c * c) * y + l * z) / det, (k * x + l * y + (a * d - b * b) * z) / det];
}

interface Candidate {
  readonly cost: number;
  readonly a: number;
  readonly b: number;
  /** The ages of both ends when it was costed; they differ once either has changed. */
  readonly stamp: number;
}

/** Candidates in order of cost: a binary heap. */
function costQueue(): { push(cost: number, a: number, b: number, stamp: number): void; pop(): Candidate | undefined; clear(): void } {
  const heap: Candidate[] = [];
  const before = (one: Candidate, other: Candidate): boolean => one.cost < other.cost || (one.cost === other.cost && (one.a < other.a || (one.a === other.a && one.b < other.b)));
  return {
    push(cost, a, b, stamp) {
      const added = { cost, a, b, stamp };
      let slot = heap.push(added) - 1;
      while (slot > 0) {
        const parent = (slot - 1) >> 1;
        if (!before(added, heap[parent]!)) break;
        heap[slot] = heap[parent]!;
        slot = parent;
      }
      heap[slot] = added;
    },
    pop() {
      const first = heap[0];
      const last = heap.pop();
      if (!first || !last || heap.length === 0) return first;
      let slot = 0;
      for (;;) {
        let child = slot * 2 + 1;
        if (child >= heap.length) break;
        if (child + 1 < heap.length && before(heap[child + 1]!, heap[child]!)) child += 1;
        if (!before(heap[child]!, last)) break;
        heap[slot] = heap[child]!;
        slot = child;
      }
      heap[slot] = last;
      return first;
    },
    clear() {
      heap.length = 0;
    },
  };
}
