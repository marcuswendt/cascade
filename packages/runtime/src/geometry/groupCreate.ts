import { isStringAttribute, levelCount, type Geometry, type Vec3 } from "@cascade/contracts";

import { geometryError } from "./attributes.js";
import { faceAreaVector, isFace, positionReader } from "./faces.js";
import { matchGroupPattern, primitiveCentre } from "./groupPattern.js";
import { groupMask, setGroup, type GroupLevel } from "./groups.js";
import { computeNormals } from "./normals.js";
import { volumeReader } from "./volumes.js";

export type GroupMergeMode = "replace" | "union" | "intersect" | "subtract";

export interface GroupCreateOptions {
  readonly name: string;
  readonly level: GroupLevel;
  /** A group pattern; empty is every element. */
  readonly base?: string;
  /** Keep what lies in an axis-aligned box, its surface included. */
  readonly bounds?: {
    readonly size: Vec3;
    readonly center: Vec3;
    /** Primitives with any point inside, rather than every point. */
    readonly partial?: boolean;
  };
  /** Keep what faces within `spreadAngle` degrees of `direction`. */
  readonly normal?: {
    readonly direction: Vec3;
    readonly spreadAngle: number;
    readonly opposite?: boolean;
  };
  /** How the result joins a group already there under the name. */
  readonly merge?: GroupMergeMode;
}

/**
 * Name a subset, by Houdini's Group Create: an element is in when it passes the
 * base pattern, the box and the direction, each only if given.
 */
export function createGroup(geometry: Geometry, options: GroupCreateOptions): Geometry {
  const { name, level, base = "", bounds, normal, merge = "replace" } = options;
  if (!/^[A-Za-z_]\w*$/.test(name))
    geometryError("group-name", `${name || "an empty name"} cannot name a group: use letters, digits and _, not starting with a digit`);
  const mask = base.trim() === ""
    ? new Uint8Array(levelCount(geometry, level)).fill(1)
    : matchGroupPattern(geometry, level, base);
  if (bounds) keep(mask, boundsTest(geometry, level, bounds));
  if (normal) keep(mask, normalTest(geometry, level, normal));

  const existing = groupMask(geometry, level, name);
  if (merge !== "replace")
    for (let element = 0; element < mask.length; element += 1) {
      const before = existing?.[element] ?? 0;
      const now = mask[element]!;
      mask[element] = merge === "union" ? before | now : merge === "intersect" ? before & now : before & (1 - now);
    }
  return setGroup(geometry, level, name, mask);
}

function keep(mask: Uint8Array, test: (element: number) => boolean): void {
  for (let element = 0; element < mask.length; element += 1)
    if (mask[element] && !test(element)) mask[element] = 0;
}

function boundsTest(
  geometry: Geometry,
  level: GroupLevel,
  { size, center, partial }: NonNullable<GroupCreateOptions["bounds"]>,
): (element: number) => boolean {
  if (![...size, ...center].every(Number.isFinite) || size.some((side) => side < 0))
    geometryError("group-bounds", "the box needs a finite centre and a size of zero or more");
  const position = positionReader(geometry);
  // The slack keeps points on the box's surface in, whatever the rounding.
  const reach = size.map((side, axis) => side / 2 + 1e-9 * (side / 2 + Math.abs(center[axis]!)));
  const near = (place: (axis: number) => number) =>
    reach.every((half, axis) => Math.abs(place(axis) - center[axis]!) <= half);
  const inside = (point: number) => near((axis) => position(point, axis));
  if (level === "point") return inside;
  const { vertexPoints, offsets } = geometry.topology;
  // A volume counts as one point at its middle, as Houdini shows it to point nodes.
  const volumeOf = volumeReader(geometry);
  const centre = [0, 1, 2].map((axis) => primitiveCentre(geometry, axis));
  return (primitive) => {
    if (volumeOf(primitive)) return near((axis) => centre[axis]!(primitive));
    const points = vertexPoints.subarray(offsets[primitive]!, offsets[primitive + 1]!);
    return points.length > 0 && (partial ? points.some(inside) : points.every(inside));
  };
}

/** A primitive's normal is its face's; a point's is its `N`, else the mean of its faces. */
function normalTest(
  geometry: Geometry,
  level: GroupLevel,
  { direction, spreadAngle, opposite }: NonNullable<GroupCreateOptions["normal"]>,
): (element: number) => boolean {
  const length = Math.hypot(...direction);
  if (!Number.isFinite(length) || length === 0) geometryError("group-direction", "the direction needs a length");
  if (!Number.isFinite(spreadAngle)) geometryError("group-spread", "the spread angle must be finite");
  // The slack keeps elements at exactly the spread angle in.
  const limit = Math.cos((Math.min(Math.max(spreadAngle, 0), 180) * Math.PI) / 180) - 1e-9;
  const facing = (x: number, y: number, z: number): boolean => {
    const size = Math.hypot(x, y, z);
    // Volumes, curves, loose points and faces without area face nowhere.
    if (size === 0) return false;
    const cosine = (x * direction[0] + y * direction[1] + z * direction[2]) / (size * length);
    return cosine >= limit || (opposite === true && -cosine >= limit);
  };
  if (level === "primitive") {
    const position = positionReader(geometry);
    return (primitive) => isFace(geometry, primitive) && facing(...faceAreaVector(geometry, primitive, position));
  }
  const own = geometry.point.N;
  const normals = own && !isStringAttribute(own) && own.size === 3 ? own : computeNormals(geometry, { level: "point" }).point.N!;
  return (point) => facing(normals.data[point * 3]!, normals.data[point * 3 + 1]!, normals.data[point * 3 + 2]!);
}
