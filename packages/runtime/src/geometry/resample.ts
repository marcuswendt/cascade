import {
  attributeArray,
  createGeometry,
  isStringAttribute,
  POSITION_ATTRIBUTE,
  PRIMITIVE_KINDS,
  type AnyAttribute,
  type Attribute,
  type AttributeStorage,
  type Geometry,
} from "@cascade/contracts";

import {
  checkAttributeName,
  geometryError,
  hasAttribute,
  positionAttribute,
} from "./attributes.js";
import { cubicSegment, type Cubic } from "./cubic.js";
import { groupMask } from "./groups.js";
import {
  arcLengths,
  bezierSegments,
  isBezier,
  isClosed,
  loosePointMask,
  primitivePoints,
} from "./primitives.js";

/**
 * Rewrite each primitive at a uniform arc-length spacing, or at a target
 * number of points or segments. The result is always a polyline: a `bezier` is
 * followed along the curve itself, its handles go, and its attributes blend
 * from anchor to anchor.
 *
 * Two decisions the shape of the data forces:
 *
 * Loose points survive untouched. A point that no primitive references is a
 * dot, `cascade-logo` is half made of them, and an operation on curves has no
 * business deleting them. Points that only the resampled primitives referenced
 * are replaced, since the new chain is the same curve at different stations.
 * Primitives that shared a point no longer do.
 *
 * The primitive count never changes, so primitive attributes, primitive groups
 * and detail are shared with the input by reference rather than rebuilt. Point
 * and vertex attributes are interpolated linearly along the chain; a string
 * attribute and a group membership take the nearer of the two source elements,
 * because there is no meaningful blend of a tag.
 */
export interface ResampleOptions {
  /** Target arc length between consecutive points. One of these three. */
  readonly spacing?: number;
  /** Target points per primitive. */
  readonly count?: number;
  /** Target segments per primitive; a closed one has at least three. */
  readonly segments?: number;
  /** Divide each edge on its own, so that the source corners stay. */
  readonly byEdge?: boolean;
  /** Restrict to a primitive group, by name or mask; the rest carry through unchanged. */
  readonly group?: string | Uint8Array;
  /** Write how far along its primitive each new point is, 0 to 1, to this point attribute. */
  readonly curveU?: string;
}

/** Points one resample may make in all; a stray tiny length must not exhaust memory. */
const MAX_POINTS = 20_000_000;

interface Plan {
  readonly closed: boolean;
  /** Length up to the end of each edge. */
  readonly cumulative: readonly number[];
  /** Divisions of each edge, or of the whole chain. */
  readonly divisions: number | readonly number[];
  readonly points: number;
}

/** The elements each new element blends: `a` at u = 0 to `b` at u = 1. */
interface Sources {
  readonly a: Int32Array;
  readonly b: Int32Array;
  readonly u: Float64Array;
}

const sources = (count: number): Sources => ({ a: new Int32Array(count), b: new Int32Array(count), u: new Float64Array(count) });

export function resampleGeometry(
  geometry: Geometry,
  options: ResampleOptions,
): Geometry {
  const { spacing, count, segments, byEdge = false, curveU } = options;
  if ([spacing, count, segments].filter((option) => option !== undefined).length !== 1)
    geometryError("resample-options", "resample takes one of spacing, count and segments");
  if (spacing !== undefined && !(spacing > 0))
    geometryError("resample-options", "spacing must be greater than zero");
  if (count !== undefined && !(count >= 2))
    geometryError("resample-options", "count must be at least 2");
  if (segments !== undefined && !(segments >= 1))
    geometryError("resample-options", "segments must be at least 1");
  if (byEdge && count !== undefined)
    geometryError("resample-options", "by edge takes spacing or segments, not count");
  if (curveU !== undefined) {
    checkAttributeName(curveU);
    if (curveU === POSITION_ATTRIBUTE) geometryError("attribute-name", "P holds the positions; choose another name");
  }
  if (geometry.primitiveCount === 0) return geometry;

  const selected =
    typeof options.group === "string"
      ? (groupMask(geometry, "primitive", options.group) ??
        geometryError(
          "missing-group",
          `primitive group ${options.group} is not present`,
        ))
      : options.group;

  const position = positionAttribute(geometry);
  const cubics = (primitive: number): Cubic[] =>
    bezierSegments(geometry, primitive).map((points) => cubicSegment(position.data, position.size, points));

  /** Divisions of a length. */
  const divide = (length: number): number =>
    spacing !== undefined ? Math.max(1, Math.round(length / spacing)) : Math.floor(segments!);

  const plans = new Array<Plan | undefined>(geometry.primitiveCount);
  let planned = 0;
  let hasCurve = false;
  for (let primitive = 0; primitive < geometry.primitiveCount; primitive += 1) {
    if (selected !== undefined && selected[primitive] !== 1) continue;
    let total = 0;
    const cumulative = isBezier(geometry, primitive)
      ? cubics(primitive).map(({ length }) => (total += length))
      : arcLengths(geometry, primitive);
    total = cumulative[cumulative.length - 1] ?? 0;
    if (!(total > 0)) continue;
    hasCurve ||= isBezier(geometry, primitive);
    const closed = isClosed(geometry, primitive);
    let divisions: number | number[];
    let steps: number;
    if (byEdge) {
      // A closed chain of one or two edges still needs three points.
      const least = closed ? Math.ceil(3 / cumulative.length) : 1;
      divisions = cumulative.map((end, edge) => Math.max(least, divide(end - (cumulative[edge - 1] ?? 0))));
      steps = divisions.reduce((sum, value) => sum + value, 0);
    } else {
      steps = Math.max(closed ? 3 : 1, count === undefined ? divide(total) : Math.floor(count) - (closed ? 0 : 1));
      divisions = steps;
    }
    const points = steps + (closed ? 0 : 1);
    planned += points;
    if (!(planned <= MAX_POINTS))
      geometryError("resample-size", `this would make more than ${MAX_POINTS.toLocaleString("en")} points; use a larger length or fewer segments`);
    plans[primitive] = { closed, cumulative, divisions, points };
  }
  if (planned === 0) return geometry;

  // Points a carried primitive still references, plus every loose point.
  const keep = loosePointMask(geometry);
  let vertexCount = planned;
  for (let primitive = 0; primitive < geometry.primitiveCount; primitive += 1)
    if (plans[primitive] === undefined)
      for (const point of primitivePoints(geometry, primitive)) {
        keep[point] = 1;
        vertexCount += 1;
      }
  const pointMap = new Int32Array(geometry.pointCount).fill(-1);
  let nextPoint = 0;
  for (let index = 0; index < keep.length; index += 1)
    if (keep[index]) pointMap[index] = nextPoint++;
  const kept = nextPoint;

  const pointSources = sources(kept + planned);
  for (let index = 0; index < keep.length; index += 1)
    if (keep[index]) pointSources.a[pointMap[index]!] = pointSources.b[pointMap[index]!] = index;
  const vertexSources = sources(vertexCount);
  const vertexPoints = new Int32Array(vertexCount);
  const offsets = new Int32Array(geometry.primitiveCount + 1);
  const along = new Float64Array(kept + planned);
  const kinds = geometry.topology.kinds.slice();
  /** Positions on curves, written over the blend of their anchors. */
  const curved = new Float64Array(hasCurve ? along.length * position.size : 0).fill(NaN);
  let nextVertex = 0;
  for (let primitive = 0; primitive < geometry.primitiveCount; primitive += 1) {
    const plan = plans[primitive];
    const points = primitivePoints(geometry, primitive);
    const start = geometry.topology.offsets[primitive]!;
    if (plan === undefined) {
      for (let local = 0; local < points.length; local += 1, nextVertex += 1) {
        vertexPoints[nextVertex] = pointMap[points[local]!]!;
        vertexSources.a[nextVertex] = vertexSources.b[nextVertex] = start + local;
      }
      offsets[primitive + 1] = nextVertex;
      continue;
    }
    const curves = isBezier(geometry, primitive) ? cubics(primitive) : undefined;
    const stride = curves ? 3 : 1;
    kinds[primitive] = PRIMITIVE_KINDS.indexOf("poly");
    walk(plan, (edge, u, fraction) => {
      const from = edge * stride;
      const to = (from + stride) % points.length;
      pointSources.a[nextPoint] = points[from]!;
      pointSources.b[nextPoint] = points[to]!;
      pointSources.u[nextPoint] = u;
      vertexSources.a[nextVertex] = start + from;
      vertexSources.b[nextVertex] = start + to;
      vertexSources.u[nextVertex] = u;
      along[nextPoint] = fraction;
      if (curves && u > 0 && u < 1) {
        const curve = curves[edge]!;
        const t = curve.parameter(u);
        for (let component = 0; component < position.size; component += 1)
          curved[nextPoint * position.size + component] = curve.at(t, component);
      }
      vertexPoints[nextVertex] = nextPoint;
      nextPoint += 1;
      nextVertex += 1;
    });
    offsets[primitive + 1] = nextVertex;
  }

  const point: Record<string, AnyAttribute> = {};
  for (const [name, attribute] of Object.entries(geometry.point))
    point[name] = interpolate(attribute, pointSources);
  const placed = (point[POSITION_ATTRIBUTE] as Attribute).data;
  for (let index = 0; index < curved.length; index += 1)
    if (!Number.isNaN(curved[index]!)) placed[index] = curved[index]!;
  if (curveU !== undefined) {
    // Points that were not resampled keep the value they had.
    const before = hasAttribute(geometry, "point", curveU) ? point[curveU]! : undefined;
    if (before && !isStringAttribute(before) && before.size === 1)
      for (let index = 0; index < kept; index += 1) along[index] = before.data[index]!;
    point[curveU] = { storage: "f64", size: 1, data: along };
  }
  const vertex: Record<string, AnyAttribute> = {};
  for (const [name, attribute] of Object.entries(geometry.vertex))
    vertex[name] = interpolate(attribute, vertexSources);

  const pointGroups: Record<string, Uint8Array> = {};
  for (const [name, mask] of Object.entries(geometry.pointGroups))
    pointGroups[name] = Uint8Array.from(along, (_, index) => mask[nearer(pointSources, index)]!);

  return createGeometry({
    pointCount: along.length,
    point,
    vertex,
    primitive: geometry.primitive,
    detail: geometry.detail,
    topology: { vertexPoints, offsets, kinds, closed: geometry.topology.closed },
    pointGroups,
    primitiveGroups: geometry.primitiveGroups,
  });
}

/** Visit each new point of a chain: its edge, how far along that edge, and how far along the whole. */
function walk({ closed, cumulative, divisions }: Plan, visit: (edge: number, u: number, fraction: number) => void): void {
  const last = cumulative.length - 1;
  const total = cumulative[last]!;
  if (typeof divisions !== "number") {
    divisions.forEach((steps, edge) => {
      const before = cumulative[edge - 1] ?? 0;
      for (let step = 0; step < steps; step += 1)
        visit(edge, step / steps, (before + ((cumulative[edge]! - before) * step) / steps) / total);
    });
  } else {
    let edge = 0;
    for (let step = 0; step < divisions; step += 1) {
      const distance = (total * step) / divisions;
      while (edge < last && cumulative[edge]! < distance) edge += 1;
      const before = cumulative[edge - 1] ?? 0;
      const span = cumulative[edge]! - before;
      visit(edge, span > 0 ? Math.min(1, Math.max(0, (distance - before) / span)) : 0, step / divisions);
    }
  }
  if (!closed) visit(last, 1, 1);
}

const nearer = ({ a, b, u }: Sources, index: number): number => (u[index]! < 0.5 ? a[index]! : b[index]!);

const INTEGER_STORAGE = new Set<AttributeStorage>(["i32", "u8"]);

function interpolate(attribute: AnyAttribute, from: Sources): AnyAttribute {
  const count = from.u.length;
  if (isStringAttribute(attribute))
    return { ...attribute, data: Int32Array.from(from.u, (_, index) => attribute.data[nearer(from, index)]!) };
  const { size, storage } = attribute;
  const data = attributeArray(storage, size * count);
  const rounds = INTEGER_STORAGE.has(storage);
  for (let index = 0; index < count; index += 1) {
    const u = from.u[index]!;
    for (let component = 0; component < size; component += 1) {
      const start = attribute.data[from.a[index]! * size + component]!;
      const end = attribute.data[from.b[index]! * size + component]!;
      // The ends exactly: a corner must not move by a rounding error.
      const value = u === 0 ? start : u === 1 ? end : start + (end - start) * u;
      data[index * size + component] = rounds ? Math.round(value) : value;
    }
  }
  return { storage, size, data };
}
