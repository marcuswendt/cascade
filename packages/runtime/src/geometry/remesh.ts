import type { Geometry } from "@cascade/contracts";

import { geometryError } from "./attributes.js";
import { FIXED, FREE, LINE, TriangleMesh } from "./triangleMesh.js";
import { cross, unit } from "./vectors.js";

export interface RemeshOptions {
  /** The edge length to aim for. */
  readonly length?: number;
  /** Rounds of splitting, merging, flipping and evening out. */
  readonly iterations?: number;
  /** Hold edges that bend by more than this many degrees. */
  readonly creaseAngle?: number;
  /** Hold the lines where groups, primitive attributes or vertex attributes change. */
  readonly seams?: boolean;
  /** A primitive mask: only these faces are remeshed. */
  readonly group?: Uint8Array;
}

/** Past this a wrong length would only hang the machine. */
const MOST_TRIANGLES = 4_000_000;

/**
 * Even triangles with edges of about one length (Botsch and Kobbelt): split
 * long edges, merge short ones, flip towards six edges per point, slide points
 * to the middle of their neighbours and put them back on the original surface.
 */
export function remeshGeometry(geometry: Geometry, options: RemeshOptions = {}): Geometry {
  const { length = 0.1, iterations = 5, creaseAngle = 40, seams = true, group } = options;
  if (!(length > 0) || !Number.isFinite(length)) geometryError("remesh-length", `Edge Length must be above zero; got ${length}`);
  if (!Number.isSafeInteger(iterations) || iterations < 0) geometryError("remesh-iterations", `Iterations must be a whole number of at least 0; got ${iterations}`);
  if (!(creaseAngle >= 0 && creaseAngle <= 180)) geometryError("remesh-crease", `Crease Angle must be from 0 to 180; got ${creaseAngle}`);
  const mesh = new TriangleMesh(geometry, { group, seams, creaseAngle });
  let area = 0;
  for (let corner = 0; corner < mesh.corners.length; corner += 3) {
    const [a, b, c] = mesh.corners.slice(corner, corner + 3).map((point) => mesh.place(point)) as [number[], number[], number[]];
    area += Math.hypot(...cross(b.map((value, axis) => value - a[axis]!), c.map((value, axis) => value - a[axis]!))) / 2;
  }
  const expected = area / (length * length * Math.sqrt(3 / 16));
  if (expected > MOST_TRIANGLES) geometryError("remesh-length", `Edge Length ${length} would make about ${Math.round(expected / 1e6)} million triangles; use a longer one`);

  const [longest, shortest] = [(length * 4) / 3, (length * 4) / 5];
  for (let round = 0; round < iterations; round += 1) {
    splitLong(mesh, longest);
    mergeShort(mesh, shortest, longest);
    evenOut(mesh);
    relax(mesh);
  }
  return mesh.build();
}

/** Longest first, so that a long thin triangle is not cut into longer, thinner ones. */
function splitLong(mesh: TriangleMesh, longest: number): void {
  for (;;) {
    const long = mesh.edges()
      .map(([a, b]) => ({ a, b, size: mesh.distance(a, b) }))
      .filter(({ a, b, size }) => size > longest && mesh.canSplit(a, b))
      .sort((one, other) => other.size - one.size);
    if (long.length === 0) return;
    for (const { a, b } of long) mesh.split(a, b);
  }
}

function mergeShort(mesh: TriangleMesh, shortest: number, longest: number): void {
  const short = mesh.edges()
    .map(([a, b]) => ({ a, b, size: mesh.distance(a, b) }))
    .filter(({ size }) => size < shortest)
    .sort((one, other) => one.size - other.size);
  for (const { a, b } of short) {
    if (mesh.facesOn(a, b).length === 0 || mesh.distance(a, b) >= shortest) continue;
    const meeting = mesh.meeting(a, b);
    if (meeting === undefined) continue;
    const [keep, gone] = meeting === a ? [a, b] : [b, a];
    const [from, to] = [mesh.place(gone), mesh.place(keep)];
    const place = meeting < 0 ? to.map((value, axis) => (value + from[axis]!) / 2) : to;
    const tooFar = [...mesh.neighbours(a), ...mesh.neighbours(b)].some((point) => {
      const at = mesh.place(point);
      return Math.hypot(at[0]! - place[0]!, at[1]! - place[1]!, at[2]! - place[2]!) > longest;
    });
    if (!tooFar && mesh.canMove(keep, place, gone) && mesh.canMove(gone, place, keep)) mesh.merge(keep, gone, place);
  }
}

/** Flip an edge where that brings its four points closer to six edges each, or four on an open edge. */
function evenOut(mesh: TriangleMesh): void {
  const off = (point: number, change: number): number => {
    const open = mesh.neighbours(point).length > mesh.around[point]!.length;
    return (mesh.neighbours(point).length + change - (open ? 4 : 6)) ** 2;
  };
  for (const [a, b] of mesh.edges()) {
    const faces = mesh.facesOn(a, b);
    if (faces.length !== 2 || mesh.isLine(a, b)) continue;
    const [c, d] = faces.map((triangle) => mesh.opposite(triangle, a, b)) as [number, number];
    if (off(a, -1) + off(b, -1) + off(c, 1) + off(d, 1) < off(a, 0) + off(b, 0) + off(c, 0) + off(d, 0)) mesh.flip(a, b);
  }
}

function relax(mesh: TriangleMesh): void {
  mesh.around.forEach((triangles, point) => {
    if (triangles.length === 0 || mesh.state[point] === FIXED) return;
    const from = mesh.place(point);
    const others = mesh.state[point] === LINE ? mesh.along(point) : mesh.neighbours(point);
    let to = [0, 1, 2].map((axis) => others.reduce((sum, other) => sum + mesh.at[other * 3 + axis]!, 0) / others.length);
    if (mesh.state[point] === FREE) {
      // Only sideways: the part along the normal would shrink the shape.
      const normal = unit(triangles.reduce((sum, triangle) => {
        const [a, b, c] = [0, 1, 2].map((corner) => mesh.place(mesh.corners[triangle * 3 + corner]!)) as [number[], number[], number[]];
        const own = cross(b.map((value, axis) => value - a[axis]!), c.map((value, axis) => value - a[axis]!));
        return sum.map((value, axis) => value + own[axis]!);
      }, [0, 0, 0] as number[]));
      if (normal) {
        const height = to.reduce((sum, value, axis) => sum + (value - from[axis]!) * normal[axis]!, 0);
        to = to.map((value, axis) => value - height * normal[axis]!);
      }
    }
    // Where the slide would fold the surface, the point still goes back to the original.
    for (const place of [to, from]) {
      const landed = mesh.original(point, place);
      if (landed && mesh.canMove(point, landed)) return mesh.move(point, landed);
    }
  });
}
