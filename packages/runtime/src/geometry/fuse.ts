import { createGeometry, type Geometry, type Groups } from "@cascade/contracts";

import { geometryError, positionAttribute } from "./attributes.js";
import { gatherAttributes } from "./delete.js";

export interface FuseOptions {
  /** Points at most this far apart merge. Zero merges exact duplicates only. */
  readonly distance: number;
  /** Points allowed to merge; undefined means all of them. */
  readonly candidates?: Uint8Array;
}

/**
 * Merge points that lie within `distance` of one another, as Houdini's Fuse
 * does. A cluster keeps its lowest-numbered point, with that point's position
 * and attributes, and the cluster's point groups are united. Corners that
 * pointed at a merged point now point at the kept one. Points nothing uses
 * stay, as in Houdini, and Clean removes them.
 *
 * Clusters are found through a grid whose cells are `distance` wide, so each
 * point is only compared with the points in its own and neighbouring cells.
 */
export function fuseGeometry(geometry: Geometry, { distance, candidates }: FuseOptions): Geometry {
  if (!(distance >= 0)) geometryError("fuse-distance", "distance must be zero or more");
  const count = geometry.pointCount;
  const { data, size } = positionAttribute(geometry);
  const parent = Int32Array.from({ length: count }, (_, point) => point);
  const find = (point: number): number => {
    let root = point;
    while (parent[root] !== root) root = parent[root]!;
    let walker = point;
    while (parent[walker] !== root) {
      const next = parent[walker]!;
      parent[walker] = root;
      walker = next;
    }
    return root;
  };
  // Always the lower index as the root, so each cluster is named by its first point.
  const join = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra < rb) parent[rb] = ra;
    else if (rb < ra) parent[ra] = rb;
  };

  const cellOf = (point: number): number[] => {
    const cell: number[] = [];
    for (let axis = 0; axis < size; axis += 1) {
      const value = data[point * size + axis]!;
      cell.push(distance > 0 ? Math.floor(value / distance) : value);
    }
    return cell;
  };
  // With no distance only the cell itself can hold an exact duplicate.
  const steps = distance > 0 ? [-1, 0, 1] : [0];
  let shifts: number[][] = [[]];
  for (let axis = 0; axis < size; axis += 1) shifts = shifts.flatMap((shift) => steps.map((step) => [...shift, step]));

  const buckets = new Map<string, number[]>();
  const members: number[] = [];
  for (let point = 0; point < count; point += 1) {
    if (candidates && !candidates[point]) continue;
    members.push(point);
    const key = cellOf(point).join(",");
    const bucket = buckets.get(key);
    if (bucket) bucket.push(point);
    else buckets.set(key, [point]);
  }
  const limit = distance * distance;
  for (const point of members) {
    const cell = cellOf(point);
    for (const shift of shifts) {
      const bucket = buckets.get(cell.map((value, axis) => value + shift[axis]!).join(","));
      if (!bucket) continue;
      for (const other of bucket) {
        if (other <= point) continue;
        let squared = 0;
        for (let axis = 0; axis < size; axis += 1) {
          const gap = data[point * size + axis]! - data[other * size + axis]!;
          squared += gap * gap;
        }
        if (squared <= limit) join(point, other);
      }
    }
  }

  const kept: number[] = [];
  const target = new Int32Array(count);
  const newIndex = new Int32Array(count);
  for (let point = 0; point < count; point += 1) {
    if (find(point) === point) {
      newIndex[point] = kept.push(point) - 1;
    }
  }
  for (let point = 0; point < count; point += 1) target[point] = newIndex[find(point)]!;
  if (kept.length === count) return geometry;

  const pointGroups: Groups = Object.fromEntries(
    Object.entries(geometry.pointGroups).map(([name, mask]) => {
      const merged = new Uint8Array(kept.length);
      for (let point = 0; point < count; point += 1) if (mask[point]) merged[target[point]!] = 1;
      return [name, merged] as const;
    }),
  );
  return createGeometry({
    pointCount: kept.length,
    point: gatherAttributes(geometry.point, kept, count),
    vertex: geometry.vertex,
    primitive: geometry.primitive,
    detail: geometry.detail,
    topology: {
      ...geometry.topology,
      vertexPoints: Int32Array.from(geometry.topology.vertexPoints, (point) => target[point]!),
    },
    pointGroups,
    primitiveGroups: geometry.primitiveGroups,
  });
}
