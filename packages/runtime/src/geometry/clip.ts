import type { Geometry } from "@cascade/contracts";

import { geometryError, positionSize } from "./attributes.js";
import { edgeKey, edgeLoops } from "./fillHoles.js";
import { faceAreaVector, positionReader } from "./faces.js";
import { primitiveKind, primitivePoints } from "./primitives.js";
import { along, dot, planeOf, Rebuild, whole, type Blend, type PlaneOptions } from "./rebuild.js";
import { joinHoles } from "./section.js";
import { cross, unit } from "./vectors.js";

export type ClipKeep = "above" | "below" | "all";

export interface ClipOptions extends PlaneOptions {
  /** Above is the side the plane faces. */
  readonly keep?: ClipKeep;
  /** Close the cut with new polygons. */
  readonly fill?: boolean;
  /** Points this close to the plane are moved onto it. */
  readonly tolerance?: number;
  /** Primitive groups to make; an empty name makes none. The last two only when all is kept. */
  readonly filledGroup?: string;
  readonly aboveGroup?: string;
  readonly belowGroup?: string;
}

interface Corner {
  readonly point: number;
  readonly from: Blend;
}

/**
 * Cut a geometry with a plane. A cut edge gets one new point, shared by the
 * polygons on it, so a surface stays connected along the cut. A concave
 * polygon may come apart into several. A polygon that lies in the plane goes
 * with the side its back is on, which is the side a solid it bounds is on.
 *
 * With everything kept, both sides share the points of the cut, unless it is
 * filled: then each side is closed on its own and they share nothing.
 */
export function clipGeometry(geometry: Geometry, options: ClipOptions = {}): Geometry {
  const { keep = "above", fill = false, tolerance = 0.001 } = options;
  const { normal, offset } = planeOf(options);
  if (!(tolerance >= 0)) geometryError("clip-tolerance", "Snapping Tolerance must be zero or more");
  const { pointCount, primitiveCount, topology } = geometry;
  if (pointCount === 0) return geometry;
  const size = positionSize(geometry);
  const position = positionReader(geometry);
  const result = new Rebuild(geometry, size);

  // A flat geometry must stay flat, so its points reach the plane within their own.
  const slide = size === 2 ? [normal[0]!, normal[1]!, 0] : normal;
  const slope = dot(slide, slide);
  const height = new Float64Array(pointCount);
  const places: number[][] = [];
  for (let point = 0; point < pointCount; point += 1) {
    const place = result.at(point);
    const above = dot(normal, place) - offset;
    const snaps = Math.abs(above) <= tolerance;
    height[point] = snaps ? 0 : above;
    places.push(snaps && slope > 1e-12 ? along(place, slide, -above / slope) : place);
  }

  const cut = (side: 1 | -1, points: Map<string, number>, group?: string): void => {
    const h = (point: number): number => side * height[point]!;
    const pointOf = (point: number): number => {
      const key = `${point}`;
      let made = points.get(key);
      if (made === undefined) points.set(key, (made = result.addPoint(places[point]!, whole(point))));
      return made;
    };
    /** Where the edge between two corners meets the plane. */
    const crossing = (v: number, w: number): Corner => {
      const [p, q] = [topology.vertexPoints[v]!, topology.vertexPoints[w]!];
      if (h(p) === 0) return { point: pointOf(p), from: whole(v) };
      if (h(q) === 0) return { point: pointOf(q), from: whole(w) };
      // Always from the lower point number, so both polygons on the edge agree.
      const [a, b] = p < q ? [p, q] : [q, p];
      const key = edgeKey(a, b);
      const u = h(a) / (h(a) - h(b));
      let point = points.get(key);
      if (point === undefined) {
        const [from, to] = [places[a]!, places[b]!];
        points.set(key, (point = result.addPoint(from.map((value, axis) => value + (to[axis]! - value) * u), { a, b, u })));
      }
      return { point, from: { a: v, b: w, u: p < q ? u : 1 - u } };
    };
    const faces: { primitive: number; corners: Corner[] }[] = [];
    const add = (primitive: number, corners: Corner[]): void => {
      result.addPrimitive(primitive, corners.map(({ point }) => point), corners.map(({ from }) => from), group);
    };

    for (let primitive = 0; primitive < primitiveCount; primitive += 1) {
      const used = [...primitivePoints(geometry, primitive)];
      if (used.length === 0) continue;
      const start = topology.offsets[primitive]!;
      const corner = (index: number): Corner => ({ point: pointOf(used[index]!), from: whole(start + index) });
      const isClosed = topology.closed[primitive] === 1;
      const entire = (): void => {
        const corners = used.map((_, index) => corner(index));
        add(primitive, corners);
        if (isClosed && kind === "poly") faces.push({ primitive, corners });
      };
      const kind = primitiveKind(geometry, primitive);
      const facing = isClosed ? side * dot(normal, faceAreaVector(geometry, primitive, position)) : 0;
      if (used.every((point) => h(point) === 0)) {
        if (isClosed && facing !== 0 ? facing < 0 : keep !== "all" || side === 1) entire();
        continue;
      }
      if (used.every((point) => h(point) >= 0)) {
        entire();
        continue;
      }
      if (used.every((point) => h(point) <= 0)) continue;
      if (kind !== "poly")
        geometryError("clip-kind", `primitive ${primitive} is a ${kind} the plane may cut; Clip cuts polygons, so resample curves first`);
      if (isClosed) {
        for (const corners of cutFace(used, h, start, corner, crossing, (point) => result.positionOf(point), cross(normal, faceAreaVector(geometry, primitive, position)))) {
          add(primitive, corners);
          faces.push({ primitive, corners });
        }
        continue;
      }
      // An open line: each run on this side, with the crossing at each cut end.
      let run: Corner[] = [];
      let crosses = false;
      const end = (): void => {
        if (crosses && run.length > 1) add(primitive, run);
        run = [];
        crosses = false;
      };
      used.forEach((point, index) => {
        const before = index > 0 ? h(used[index - 1]!) : 0;
        if (h(point) >= 0) {
          if (before < 0 && h(point) > 0) run.push(crossing(start + index - 1, start + index));
          run.push(corner(index));
          crosses ||= h(point) > 0;
        } else {
          if (before > 0) run.push(crossing(start + index - 1, start + index));
          end();
        }
      });
      end();
    }
    if (fill) fillCut(faces);
  };

  /** Close the loops of edges in the plane that only one polygon of a side uses. */
  const fillCut = (faces: readonly { primitive: number; corners: Corner[] }[]): void => {
    const onPlane = (point: number): boolean => result.sourceOf(point).u > 0 || height[result.sourceOf(point).a] === 0;
    const loops = edgeLoops(faces.flatMap(({ primitive, corners }) =>
      corners.map((from, index) => {
        const to = corners[(index + 1) % corners.length]!;
        return { from: from.point, to: to.point, primitive, corner: to.from };
      })), ({ from, to }) => onPlane(from) && onPlane(to));
    if (loops.length === 0) return;
    const side = filling;
    const x = unit(cross(normal, Math.abs(normal[0]!) < 0.9 ? [1, 0, 0] : [0, 1, 0]))!;
    // The filling faces away from its side, so its plane turns with it.
    const y = cross(normal, x).map((value) => -side * value);
    for (const polygon of joinHoles(loops.map((loop) => loop.map((edge) => {
      const place = result.positionOf(edge.to);
      return { x: dot(x, place), y: dot(y, place), edge };
    })))) {
      result.addPrimitive(polygon[0]!.edge.primitive, polygon.map(({ edge }) => edge.to), polygon.map(({ edge }) => edge.corner), options.filledGroup);
      if (keep === "all") {
        const group = side === 1 ? options.aboveGroup : options.belowGroup;
        if (group) result.group(group).push(result.primitiveCount - 1);
      }
    }
  };

  let filling: 1 | -1 = 1;
  if (fill && options.filledGroup) result.group(options.filledGroup);
  if (keep === "all") for (const name of [options.aboveGroup, options.belowGroup]) if (name) result.group(name);
  const shared = new Map<string, number>();
  if (keep !== "below") cut(1, shared, keep === "all" ? options.aboveGroup : undefined);
  filling = -1;
  if (keep !== "above") cut(-1, fill ? new Map() : shared, keep === "all" ? options.belowGroup : undefined);
  result.addLoosePoints((point) => keep === "all" || (keep === "above" ? height[point]! >= 0 : height[point]! <= 0));
  return result.build();
}

/**
 * The pieces of one closed polygon on the positive side. The cut meets the
 * polygon in places where it leaves the side and places where it comes back.
 * In order along the cut, the first way out joins the first way back, and so
 * on, because the polygon's inside lies between the two.
 */
function cutFace(
  used: readonly number[],
  h: (point: number) => number,
  start: number,
  corner: (index: number) => Corner,
  crossing: (from: number, to: number) => Corner,
  place: (point: number) => readonly number[],
  line: readonly number[],
): Corner[][] {
  const count = used.length;
  const runs: Corner[][] = [];
  const first = used.findIndex((point, index) => h(point) > 0 && h(used[(index + count - 1) % count]!) <= 0);
  for (let step = 0; step < count; step += 1) {
    const index = (first + step) % count;
    if (!(h(used[index]!) > 0)) continue;
    const before = (index + count - 1) % count;
    const after = (index + 1) % count;
    if (h(used[before]!) <= 0) runs.push([crossing(start + before, start + index)]);
    const run = runs[runs.length - 1]!;
    run.push(corner(index));
    if (h(used[after]!) <= 0) run.push(crossing(start + index, start + after));
  }
  const order = (end: (run: Corner[]) => Corner): Corner[][] => {
    const at = new Map(runs.map((run) => [run, dot(line, place(end(run).point))]));
    return [...runs].sort((a, b) => at.get(a)! - at.get(b)!);
  };
  const comingBack = order((run) => run[0]!);
  const next = new Map(order((run) => run[run.length - 1]!).map((run, index) => [run, comingBack[index]!]));
  const pieces: Corner[][] = [];
  const done = new Set<Corner[]>();
  for (const run of runs) {
    const piece: Corner[] = [];
    for (let current = run; !done.has(current); current = next.get(current)!) {
      done.add(current);
      piece.push(...current);
    }
    // A corner that only touches the plane is both a way out and a way back.
    const corners = piece.filter(({ point }, index) => point !== piece[(index + 1) % piece.length]!.point);
    if (corners.length >= 3) pieces.push(corners);
  }
  return pieces;
}
