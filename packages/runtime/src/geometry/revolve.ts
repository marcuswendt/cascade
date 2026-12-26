import type { Geometry } from "@cascade/contracts";

import { geometryError } from "./attributes.js";
import { primitiveKind, primitivePoints } from "./primitives.js";
import { along, dot, planeOf, Rebuild, whole, type Blend } from "./rebuild.js";
import { cross } from "./vectors.js";

export interface RevolveOptions {
  /** A place on the axis, and the way the axis runs. */
  readonly origin?: readonly number[];
  readonly direction?: readonly number[];
  /** Faces around the circle, or along the arc. */
  readonly divisions?: number;
  /** All the way round, or from the first angle to the second. */
  readonly type?: "closed" | "arc";
  /** Degrees. A full turn reads only the first. */
  readonly angles?: readonly [number, number];
  /** Close what the turn leaves open. */
  readonly endCaps?: boolean;
  /** Turn every face to look the other way. */
  readonly reverse?: boolean;
  /** A primitive group for the caps; an empty name makes none. */
  readonly capGroup?: string;
}

/**
 * Turn outlines about an axis into surfaces. A profile point on the axis stays
 * one point. Faces look away from the axis side of an open profile and out of
 * a closed one, whichever way the profile was drawn.
 *
 * With end caps, an open profile is closed towards the axis: a full turn gets
 * a flat polygon at each end that is off the axis, and an arc also gets a
 * wall at its first and last angle, so the result is a solid slice. A closed
 * profile needs caps only on an arc. An open profile that runs flat has no
 * thickness, so it gets none.
 */
export function revolveGeometry(geometry: Geometry, options: RevolveOptions = {}): Geometry {
  const { origin = [0, 0, 0], divisions = 24, endCaps = true, reverse = false, capGroup } = options;
  const axis = planeOf({ origin, direction: options.direction }).normal;
  let [first, last] = options.angles ?? [0, 360];
  if (!Number.isFinite(first) || !Number.isFinite(last)) geometryError("revolve-angle", "Start and End Angle must be finite");
  const sweep = Math.abs(last - first);
  if (options.type === "arc" && (sweep === 0 || sweep > 360))
    geometryError("revolve-angle", `an arc needs a turn above 0 and up to 360 degrees; got ${sweep}`);
  const full = options.type !== "arc" || sweep === 360;
  if (last < first || full) [first, last] = full ? [first, first + 360] : [last, first];
  const least = full ? 3 : 1;
  if (!Number.isSafeInteger(divisions) || divisions < least)
    geometryError("revolve-divisions", `Divisions must be a whole number of at least ${least}; got ${divisions}`);
  const columns = full ? divisions : divisions + 1;
  const turns = Array.from({ length: columns }, (_, column) => {
    const angle = ((first + ((last - first) * column) / divisions) * Math.PI) / 180;
    return [Math.cos(angle), Math.sin(angle)] as const;
  });

  const result = new Rebuild(geometry, 3);
  const { pointCount, primitiveCount, topology } = geometry;
  // Height along the axis, and the arm that reaches from the axis to the point.
  const heights: number[] = [];
  const arms: number[][] = [];
  let extent = 0;
  for (let point = 0; point < pointCount; point += 1) {
    const from = along(result.at(point), origin, -1);
    const height = dot(from, axis);
    heights.push(height);
    arms.push(along(from, axis, -height));
    extent = Math.max(extent, Math.hypot(...from));
  }
  const radii = arms.map((arm) => {
    const radius = Math.hypot(...arm);
    return radius <= extent * 1e-6 ? 0 : radius;
  });
  const centre = (point: number): number[] => along(origin, axis, heights[point]!);
  const rings: number[][] = [];
  /** A point's places around the axis; one on the axis is a ring of one. */
  const ringOf = (point: number): number[] =>
    (rings[point] ??= radii[point] === 0
      ? [result.addPoint(centre(point), whole(point))]
      : turns.map(([cos, sin]) => {
          const arm = arms[point]!;
          return result.addPoint(along(along(centre(point), arm, cos), cross(axis, arm), sin), whole(point));
        }));
  const hubs = new Map<number, number>();
  /** Where an end of a profile meets the axis when it is closed towards it. */
  const hubOf = (point: number): number => {
    if (radii[point] === 0) return ringOf(point)[0]!;
    let hub = hubs.get(point);
    if (hub === undefined) hubs.set(point, (hub = result.addPoint(centre(point), whole(point))));
    return hub;
  };

  if (capGroup) result.group(capGroup);
  for (let primitive = 0; primitive < primitiveCount; primitive += 1) {
    const kind = primitiveKind(geometry, primitive);
    if (kind !== "poly") geometryError("revolve-kind", `primitive ${primitive} is a ${kind}; Revolve takes polygons and polylines, so resample curves first`);
    const profile = [...primitivePoints(geometry, primitive)];
    const start = topology.offsets[primitive]!;
    const isClosed = topology.closed[primitive] === 1;
    const count = profile.length;
    if (count < 2) continue;
    const reach = profile.reduce((best, point) => (radii[point]! > radii[best]! ? point : best), profile[0]!);
    if (radii[reach] === 0) geometryError("revolve-axis", `primitive ${primitive} lies on the axis, so turning it makes no surface`);
    const crosses = profile.find((point) => radii[point]! > 0 && dot(arms[point]!, arms[reach]!) < -0.999999 * radii[point]! * radii[reach]!);
    if (crosses !== undefined)
      geometryError("revolve-axis", `primitive ${primitive} crosses the axis at points ${reach} and ${crosses}, so the surface would pass through itself; move it to one side, or clip it first`);

    // The area between the profile and the axis, above zero when outside is on the right.
    const edges = isClosed ? count : count - 1;
    let area = 0;
    for (let edge = 0; edge < edges; edge += 1) {
      const [a, b] = [profile[edge]!, profile[(edge + 1) % count]!];
      area += ((radii[a]! + radii[b]!) / 2) * (heights[b]! - heights[a]!);
    }
    const flip = area < 0 !== reverse;
    const add = (points: number[], vertices: Blend[], group?: string): void => {
      if (flip) [points, vertices] = [[...points].reverse(), [...vertices].reverse()];
      result.addPrimitive(primitive, points, vertices, group, true);
    };
    for (let edge = 0; edge < edges; edge += 1) {
      const next = (edge + 1) % count;
      const [low, high] = [ringOf(profile[edge]!), ringOf(profile[next]!)];
      if (low === high || (low.length === 1 && high.length === 1)) continue;
      const [a, b] = [whole(start + edge), whole(start + next)];
      for (let column = 0; column < divisions; column += 1) {
        const after = (column + 1) % columns;
        if (low.length === 1) add([low[0]!, high[after]!, high[column]!], [a, b, b]);
        else if (high.length === 1) add([low[column]!, low[after]!, high[0]!], [a, a, b]);
        else add([low[column]!, low[after]!, high[after]!, high[column]!], [a, a, b, b]);
      }
    }

    if (!endCaps || Math.abs(area) <= 1e-12 * extent * extent || (isClosed && full)) continue;
    const bottom = profile[0]!;
    const top = profile[count - 1]!;
    if (!isClosed)
      for (const [end, vertex] of [[bottom, start], [top, start + count - 1]] as const) {
        const ring = ringOf(end);
        if (ring.length === 1) continue;
        const cap = full ? [...ring] : [...ring, hubOf(end)];
        if (end === bottom) cap.reverse();
        add(cap, cap.map(() => whole(vertex)), capGroup);
      }
    if (full) continue;
    for (const column of [0, columns - 1]) {
      const wall = profile.map((point) => ringOf(point)[radii[point] === 0 ? 0 : column]!);
      const vertices = profile.map((_, index) => whole(start + index));
      if (!isClosed) {
        if (radii[top]! > 0) {
          wall.push(hubOf(top));
          vertices.push(whole(start + count - 1));
        }
        if (radii[bottom]! > 0) {
          wall.push(hubOf(bottom));
          vertices.push(whole(start));
        }
      }
      if (column > 0) {
        wall.reverse();
        vertices.reverse();
      }
      add(wall, vertices, capGroup);
    }
  }
  return result.build(["N"]);
}
