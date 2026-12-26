import type { Geometry } from "@cascade/contracts";

import { checkAttributeName, geometryError, numericAttribute, setAttribute } from "./attributes.js";
import { faceAreaVector, positionReader } from "./faces.js";
import { setGroup } from "./groups.js";
import { computeNormals } from "./normals.js";
import { along, dot, movePoints } from "./rebuild.js";
import { surfaceSearch, type SurfaceHit } from "./surface.js";
import { unit } from "./vectors.js";

export interface RayOptions {
  /** Along a ray from each point, or to the closest place on the surface. */
  readonly method?: "ray" | "nearest";
  /** The way every ray goes; left out, each follows its point's normal. */
  readonly direction?: readonly number[];
  readonly facing?: "forward" | "reverse" | "both";
  /** The last surface a ray meets rather than the first. */
  readonly farthest?: boolean;
  /** Hits further than this do not count. */
  readonly maxDistance?: number;
  /** Move the points; off, only write what was asked for. */
  readonly move?: boolean;
  /** How much of the way to go: 1 is onto the surface. */
  readonly scale?: number;
  /** Then off the surface, along its normal. */
  readonly lift?: number;
  /** Give each point that hit the surface's normal. */
  readonly normals?: boolean;
  /** A point attribute for the distance to the hit, -1 without one. */
  readonly distanceAttribute?: string;
  readonly hitGroup?: string;
  /** A point mask: the others are left out. */
  readonly group?: Uint8Array;
  /** A primitive mask over the surface. */
  readonly surfaceGroup?: Uint8Array;
}

/** Project points onto the faces of another geometry. A point that misses stays. */
export function rayGeometry(geometry: Geometry, surface: Geometry, options: RayOptions = {}): Geometry {
  const { method = "ray", facing = "forward", farthest = false, maxDistance, move = true, scale = 1, lift = 0, group } = options;
  if (maxDistance !== undefined && !(maxDistance >= 0)) geometryError("ray-distance", "Max Distance must be zero or more");
  if (!Number.isFinite(scale) || !Number.isFinite(lift)) geometryError("ray-scale", "Scale and Lift must be finite");
  const fixed = options.direction && unit(options.direction);
  if (options.direction && !fixed) geometryError("ray-direction", "Direction must have a length above zero");
  const distanceName = options.distanceAttribute?.trim() ?? "";
  const hitName = options.hitGroup?.trim() ?? "";
  if (distanceName) checkAttributeName(distanceName);
  if (distanceName === "P" || distanceName === "N") geometryError("ray-distance-name", `the distance cannot be written to ${distanceName}`);

  const normalsOf = (source: Geometry) => numericAttribute(source.point.N, "point.N", [3]) ?? numericAttribute(computeNormals(source, { level: "point" }).point.N, "point.N", [3])!;
  const own = (method === "ray" && !fixed) || options.normals ? normalsOf(geometry).data : undefined;
  const search = surfaceSearch(surface, options.surfaceGroup);
  const read = positionReader(geometry);
  const place = (point: number): number[] => [read(point, 0), read(point, 1), read(point, 2)];
  const find = (point: number): SurfaceHit | undefined => {
    const from = place(point);
    if (method === "nearest") return search.nearest(from, maxDistance);
    const way = fixed ?? unit(Array.from(own!.subarray(point * 3, point * 3 + 3)));
    if (!way) return undefined;
    const ahead = facing === "reverse" ? undefined : search.cast(from, way, maxDistance, farthest);
    const behind = facing === "forward" ? undefined : search.cast(from, way.map((value) => -value), maxDistance, farthest);
    if (!ahead || !behind) return ahead ?? behind;
    return behind.distance > ahead.distance === farthest ? behind : ahead;
  };

  const surfacePosition = positionReader(surface);
  const smooth = (["vertex", "point"] as const).map((level) => ({ level, normal: numericAttribute(surface[level].N, `${level}.N`, [3]) })).find(({ normal }) => normal);
  const normalAt = ({ primitive, vertices, weights }: SurfaceHit): number[] => {
    const elements = smooth?.level === "point" ? vertices.map((vertex) => surface.topology.vertexPoints[vertex]!) : vertices;
    const blended = smooth && unit([0, 1, 2].map((axis) => dot(weights, elements.map((element) => smooth.normal!.data[element * 3 + axis]!))));
    return blended ?? unit(faceAreaVector(surface, primitive, surfacePosition)) ?? [0, 0, 0];
  };

  const hits = Array.from({ length: geometry.pointCount }, (_, point) => (group && !group[point] ? undefined : find(point)));
  let result = geometry;
  if (move)
    result = movePoints(geometry, (point) => {
      const from = place(point);
      const hit = hits[point];
      if (!hit) return from;
      const reached = scale === 1 ? hit.at : along(from, along(hit.at, from, -1), scale);
      return lift === 0 ? reached : along(reached, normalAt(hit), lift);
    });
  if (options.normals) {
    const data = Float64Array.from(own!);
    hits.forEach((hit, point) => hit && data.set(normalAt(hit), point * 3));
    result = setAttribute(result, "point", "N", { storage: "f64", size: 3, data });
  }
  if (distanceName) result = setAttribute(result, "point", distanceName, { storage: "f64", size: 1, data: Float64Array.from(hits, (hit) => hit?.distance ?? -1) });
  if (hitName) result = setGroup(result, "point", hitName, Uint8Array.from(hits, (hit) => (hit ? 1 : 0)));
  return result;
}
