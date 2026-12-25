import { createGeometry, emptyGeometry, PRIMITIVE_KINDS, type Geometry } from "@cascade/contracts";

import { geometryError } from "./attributes.js";
import { faceAreaVector, positionReader } from "./faces.js";
import { requireSolid, windingNumber, type MeshAnalysis } from "./meshCheck.js";
import type { SolidInput, SolidKernel, SolidOperation } from "./solidKernel.js";

type Point2 = readonly [number, number];
type Point3 = [number, number, number];

/** Which input a result triangle came from: the kernel's `origin`. */
export const BOOLEAN_ORIGIN = { a: 0, b: 1 } as const;

/**
 * Union, intersection or difference of two solids. Either input may hold many
 * shells, overlapping or hollow. The result is triangles with positions only,
 * so an input carrying anything else is refused rather than stripped.
 */
export async function booleanGeometry(
  kernel: SolidKernel,
  operation: SolidOperation,
  a: Geometry,
  b: Geometry,
): Promise<Geometry> {
  requirePositionsOnly(a, "Input A");
  requirePositionsOnly(b, "Input B");
  const analysisA = requireSolid(a, "Input A");
  const analysisB = requireSolid(b, "Input B");
  const { vertices, triangles, mergeFrom, mergeTo } = await kernel.combine(
    operation,
    await solidsOf(kernel, a, analysisA, "Input A", BOOLEAN_ORIGIN.a),
    await solidsOf(kernel, b, analysisB, "Input B", BOOLEAN_ORIGIN.b),
  );
  const count = triangles.length / 3;
  if (count === 0) return emptyGeometry(3);
  const pointOf = Int32Array.from({ length: vertices.length / 3 }, (_, i) => i);
  mergeFrom.forEach((from, i) => (pointOf[from] = mergeTo[i]!));
  return createGeometry({
    pointCount: vertices.length / 3,
    point: { P: { storage: "f64", size: 3, data: vertices } },
    topology: {
      vertexPoints: Int32Array.from(triangles, (vertex) => pointOf[vertex]!),
      offsets: Int32Array.from({ length: count + 1 }, (_, i) => i * 3),
      kinds: new Uint8Array(count).fill(PRIMITIVE_KINDS.indexOf("poly")),
      closed: new Uint8Array(count).fill(1),
    },
  });
}

function requirePositionsOnly(geometry: Geometry, what: string): void {
  const extra = [
    ...Object.keys(geometry.point).filter((name) => name !== "P").map((name) => `point attribute ${name}`),
    ...Object.keys(geometry.vertex).map((name) => `vertex attribute ${name}`),
    ...Object.keys(geometry.primitive).map((name) => `primitive attribute ${name}`),
    ...Object.keys(geometry.detail).map((name) => `detail attribute ${name}`),
    ...Object.keys(geometry.pointGroups).map((name) => `point group ${name}`),
    ...Object.keys(geometry.primitiveGroups).map((name) => `primitive group ${name}`),
  ];
  if (extra.length)
    geometryError("boolean-attributes", `${what} carries ${extra.join(", ")}, which a boolean cannot keep yet. Cut first and add them after.`);
}

/** One kernel solid per outer shell, each with the cavities inside it. */
async function solidsOf(
  kernel: SolidKernel,
  geometry: Geometry,
  analysis: MeshAnalysis,
  what: string,
  origin: number,
): Promise<SolidInput[]> {
  const { partOfPrimitive } = analysis;
  const owner = shellOwners(geometry, analysis, what);
  const { triangles, faces } = await triangulateFaces(kernel, geometry, what);
  const position = positionReader(geometry);
  const members = new Map<number, number[]>();
  faces.primitive.forEach((primitive, triangle) => {
    const shell = owner[partOfPrimitive[primitive]!]!;
    const list = members.get(shell);
    if (list) list.push(triangle);
    else members.set(shell, [triangle]);
  });
  const local = new Int32Array(geometry.pointCount).fill(-1);
  return [...members.values()].map((list) => {
    const used: number[] = [];
    const corners = new Uint32Array(list.length * 3);
    list.forEach((triangle, i) => {
      for (let k = 0; k < 3; k += 1) {
        const point = triangles[triangle * 3 + k]!;
        if (local[point]! < 0) local[point] = used.push(point) - 1;
        corners[i * 3 + k] = local[point]!;
      }
    });
    const vertices = new Float64Array(used.length * 3);
    used.forEach((point, i) => {
      for (let axis = 0; axis < 3; axis += 1) vertices[i * 3 + axis] = position(point, axis);
      local[point] = -1;
    });
    return { origin, stride: 3, vertices, triangles: corners, faces: Uint32Array.from(list, (triangle) => faces.id[triangle]!) };
  });
}

/** Per part, the outer shell it belongs to: itself, or for a cavity the smallest shell that holds all of it. */
function shellOwners(geometry: Geometry, { parts, partOfPrimitive }: MeshAnalysis, what: string): number[] {
  const position = positionReader(geometry);
  const at = (point: number): Point3 => [position(point, 0), position(point, 1), position(point, 2)];
  const { vertexPoints, offsets } = geometry.topology;
  return parts.map((part, index) => {
    if (!part.cavity) return index;
    const points = new Set<number>();
    partOfPrimitive.forEach((of, primitive) => {
      if (of === index) for (let v = offsets[primitive]!; v < offsets[primitive + 1]!; v += 1) points.add(vertexPoints[v]!);
    });
    const holder = parts
      .map((_, shell) => shell)
      .filter((shell) => !parts[shell]!.cavity && [0, 1, 2].every((axis) =>
        parts[shell]!.bounds.min[axis]! <= part.bounds.min[axis]! && parts[shell]!.bounds.max[axis]! >= part.bounds.max[axis]!))
      .sort((x, y) => parts[x]!.volume! - parts[y]!.volume!)
      .find((shell) => {
        const chosen = parts.map((_, i) => i === shell);
        return [...points].every((point) => windingNumber(geometry, partOfPrimitive, chosen, at, at(point)) > 0.499);
      });
    if (holder === undefined)
      geometryError("not-solid", `${what} has a cavity that no single part holds, near (${at([...points][0]!).join(", ")}).`);
    return holder;
  });
}

/**
 * Every face as triangles. `id` is shared by the triangles of a flat face, so
 * the kernel may merge them again, and separate for a bent one.
 */
async function triangulateFaces(kernel: SolidKernel, geometry: Geometry, what: string) {
  const { vertexPoints, offsets } = geometry.topology;
  const position = positionReader(geometry);
  const perFace: (readonly (readonly number[])[])[] = [];
  const flat: boolean[] = [];
  const hard: { primitive: number; polygon: Point2[]; area: number }[] = [];
  for (let primitive = 0; primitive < geometry.primitiveCount; primitive += 1) {
    const start = offsets[primitive]!;
    const sides = offsets[primitive + 1]! - start;
    flat.push(true);
    perFace.push([[0, 1, 2]]);
    if (sides === 3) continue;
    const normal = faceAreaVector(geometry, primitive, position);
    const area = Math.hypot(...normal);
    if (area === 0) geometryError("boolean-face", `${what}: primitive ${primitive} has ${sides} sides and no area.`);
    const [nx, ny, nz] = normal.map((value) => value / area) as Point3;
    // (u, v, normal) is right-handed, so the polygon stays counter-clockwise.
    const pick: Point3 = Math.abs(nx) < 0.6 ? [1, 0, 0] : [0, 1, 0];
    const ux = ny * pick[2] - nz * pick[1], uy = nz * pick[0] - nx * pick[2], uz = nx * pick[1] - ny * pick[0];
    const length = Math.hypot(ux, uy, uz);
    const u = [ux / length, uy / length, uz / length] as const;
    const v = [ny * u[2] - nz * u[1], nz * u[0] - nx * u[2], nx * u[1] - ny * u[0]] as const;
    const origin = vertexPoints[start]!;
    let reach = 0, lift = 0;
    const polygon = Array.from({ length: sides }, (_, i): Point2 => {
      const [x, y, z] = [0, 1, 2].map((axis) => position(vertexPoints[start + i]!, axis) - position(origin, axis)) as Point3;
      reach = Math.max(reach, Math.hypot(x, y, z));
      lift = Math.max(lift, Math.abs(x * nx + y * ny + z * nz));
      return [x * u[0] + y * u[1] + z * u[2], x * v[0] + y * v[1] + z * v[2]];
    });
    flat[primitive] = lift <= 1e-10 * reach;
    const fan = Array.from({ length: sides - 2 }, (_, i) => [0, i + 1, i + 2]);
    // Every corner to the left of the first side, each further round than the last: a fan fits.
    const fits = fan.every(([, i, j]) => turn(polygon[0]!, polygon[i!]!, polygon[j!]!) > 1e-12 * area && turn(polygon[0]!, polygon[1]!, polygon[j!]!) > 1e-12 * area);
    if (fits) perFace[primitive] = fan;
    else hard.push({ primitive, polygon, area });
  }
  if (hard.length) {
    const solved = await kernel.triangulate(hard.map(({ polygon }) => polygon));
    hard.forEach(({ primitive, polygon, area }, i) => {
      const covered = solved[i]!.reduce((sum, [p, q, r]) => sum + Math.abs(turn(polygon[p]!, polygon[q]!, polygon[r]!)) / 2, 0);
      if (solved[i]!.length !== polygon.length - 2 || Math.abs(covered - area) > 1e-6 * area)
        geometryError("boolean-face", `${what}: primitive ${primitive} crosses itself, so it has no inside.`);
      perFace[primitive] = solved[i]!;
    });
  }
  const triangles: number[] = [];
  const primitives: number[] = [];
  const id: number[] = [];
  perFace.forEach((list, primitive) => {
    const first = id.length;
    for (const corners of list) {
      for (const corner of corners) triangles.push(vertexPoints[offsets[primitive]! + corner]!);
      primitives.push(primitive);
      id.push(flat[primitive] ? first : id.length);
    }
  });
  return { triangles, faces: { primitive: primitives, id } };
}

/** Twice the signed area of a triangle. */
function turn(a: Point2, b: Point2, c: Point2): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}
