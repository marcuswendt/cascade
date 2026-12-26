import { attributeArray, createGeometry, emptyGeometry, isStringAttribute, PRIMITIVE_KINDS, type AnyAttribute, type AttributeSet, type Geometry, type Groups } from "@cascade/contracts";

import { geometryError } from "./attributes.js";
import { faceAreaVector, positionReader } from "./faces.js";
import { mergeGeometries } from "./merge.js";
import { requireSolid, windingNumber, type MeshAnalysis } from "./meshCheck.js";
import type { SolidKernel, SolidMesh, SolidOperation } from "./solidKernel.js";
import { surfaceSearch, type SurfaceSearch } from "./surface.js";

type Point2 = readonly [number, number];
type Point3 = [number, number, number];

/** Both inputs as triangles over one merged table: A's primitives and shells first, then B's. */
interface Source {
  readonly table: Geometry;
  /** Three vertices of the table per triangle. */
  readonly corners: number[];
  readonly primitive: number[];
  readonly shell: number[];
  /** Per primitive, whether it lies in a plane. */
  readonly flat: boolean[];
}

/**
 * Union, intersection or difference of two solids. Either input may hold many
 * shells, overlapping or hollow. The result is triangles.
 *
 * Attributes and groups follow Merge's rules for names, then each triangle
 * reads its source face: new corners interpolate numbers, and take a string or
 * a group only where the corners around them agree. A point on the seam reads
 * A first. `cutGroup` names the faces B leaves behind when it cuts or
 * intersects; faces of a subtracted B turn inside out, so their `N` does too.
 */
export async function booleanGeometry(
  kernel: SolidKernel,
  operation: SolidOperation,
  a: Geometry,
  b: Geometry,
  cutGroup = "cut",
): Promise<Geometry> {
  const source: Source = { table: mergeGeometries([a, b]), corners: [], primitive: [], shell: [], flat: [] };
  let shells = 0, vertexBase = 0, shellsOfA = 0;
  for (const [geometry, what] of [[a, "Input A"], [b, "Input B"]] as const) {
    const analysis = requireSolid(geometry, what);
    const owner = shellOwners(geometry, analysis, what);
    const { triangles, primitives, flat } = await triangulateFaces(kernel, geometry, what);
    const primitiveBase = source.flat.length;
    for (const vertex of triangles) source.corners.push(vertex + vertexBase);
    for (const primitive of primitives) {
      source.primitive.push(primitive + primitiveBase);
      source.shell.push(owner[analysis.partOfPrimitive[primitive]!]! + shells);
    }
    for (const value of flat) source.flat.push(value);
    vertexBase += geometry.vertexCount;
    shells += analysis.parts.length;
    shellsOfA ||= shells;
  }
  const keys = faceKeys(source.table);
  const solids = solidsOf(source, faceNumbers(source, keys, operation === "union" ? Infinity : a.primitiveCount));
  const { vertices, triangles, faces } = await kernel.combine(
    operation,
    solids.filter(({ shell }) => shell < shellsOfA).map(({ mesh }) => mesh),
    solids.filter(({ shell }) => shell >= shellsOfA).map(({ mesh }) => mesh),
  );
  const count = faces.length;
  if (count === 0) return emptyGeometry(3);
  const fromB = (triangle: number): boolean => source.primitive[faces[triangle]!]! >= a.primitiveCount;

  // Per result corner: the three source vertices around it and their weights.
  const around = new Int32Array(count * 9);
  const weights = new Float64Array(count * 9);
  const position = positionReader(source.table);
  const { vertexPoints, offsets } = source.table.topology;
  for (let corner = 0; corner < count * 3; corner += 1) {
    const from = faces[Math.floor(corner / 3)]!;
    for (let k = 0; k < 3; k += 1) around[corner * 3 + k] = source.corners[from * 3 + k]!;
    if (keys[source.primitive[from]!] !== null) weights[corner * 3] = 1;
    else {
      const [p, q, r] = [0, 1, 2].map((k) => [0, 1, 2].map((axis) => position(vertexPoints[around[corner * 3 + k]!]!, axis))) as [Point3, Point3, Point3];
      weights.set(barycentric(Array.from(vertices.subarray(triangles[corner]! * 3, triangles[corner]! * 3 + 3)) as Point3, p, q, r), corner * 3);
    }
  }
  const pointCount = vertices.length / 3;
  const seen = [new Int32Array(pointCount).fill(-1), new Int32Array(pointCount).fill(-1)] as const;
  triangles.forEach((point, corner) => {
    const side = seen[fromB(Math.floor(corner / 3)) ? 1 : 0];
    if (side[point]! < 0) side[point] = corner;
  });
  const primitiveOf = new Int32Array(source.table.vertexCount);
  for (let i = 0; i < source.table.primitiveCount; i += 1) primitiveOf.fill(i, offsets[i]!, offsets[i + 1]!);

  /** One attribute or mask at a level of the result. `corner` picks a result corner, `element` turns a source vertex into an index. */
  const resample = (name: string, attribute: AnyAttribute, total: number, corner: (index: number) => number, element: (vertex: number) => number): AnyAttribute => {
    const text = isStringAttribute(attribute);
    const { size } = attribute;
    const data = text ? new Int32Array(total) : attributeArray(attribute.storage, total * size);
    const whole = !text && (attribute.storage === "i32" || attribute.storage === "u8");
    for (let index = 0; index < total; index += 1) {
      const at = corner(index);
      const used = [0, 1, 2].filter((k) => weights[at * 3 + k]! > 0);
      const turned = name === "N" && size === 3 && operation === "subtract" && fromB(Math.floor(at / 3));
      for (let c = 0; c < size; c += 1) {
        const values = used.map((k) => attribute.data[element(around[at * 3 + k]!) * size + c]!);
        let value = values[0]!;
        if (values.some((other) => other !== value)) {
          value = text ? -1 : values.reduce((sum, other, i) => sum + other * weights[at * 3 + used[i]!]!, 0);
          if (whole) value = Math.round(value);
        }
        data[index * size + c] = turned && value ? -value : value;
      }
    }
    return { ...attribute, data } as AnyAttribute;
  };
  const level = (set: AttributeSet, total: number, corner: (name: string) => (index: number) => number, element: (vertex: number) => number): Record<string, AnyAttribute> =>
    Object.fromEntries(Object.entries(set).filter(([name]) => set !== source.table.point || name !== "P")
      .map(([name, attribute]) => [name, resample(name, attribute, total, corner(name), element)]));
  /** A mask reads as strings do: in where every corner around is in. */
  const masks = (groups: Groups, total: number, corner: (name: string) => (index: number) => number, element: (vertex: number) => number): Record<string, Uint8Array> =>
    Object.fromEntries(Object.entries(groups).map(([name, mask]) => {
      const { data } = resample(name, { storage: "string", size: 1, table: [], data: Int32Array.from(mask) }, total, corner(name), element);
      return [name, Uint8Array.from(data, (member) => (member === 1 ? 1 : 0))];
    }));
  const onPoint = (inA: object, inB: object) => (name: string) => (point: number): number => {
    const [first, second] = name in inA || !(name in inB) ? seen : [seen[1], seen[0]];
    return first[point]! >= 0 ? first[point]! : second[point]!;
  };
  const primitiveGroups = masks(source.table.primitiveGroups, count, () => (i) => i * 3, (vertex) => primitiveOf[vertex]!);
  if (cutGroup && operation !== "union")
    primitiveGroups[cutGroup] = Uint8Array.from({ length: count }, (_, i) => (fromB(i) || primitiveGroups[cutGroup]?.[i] ? 1 : 0));
  return createGeometry({
    pointCount,
    point: { P: { storage: "f64", size: 3, data: vertices }, ...level(source.table.point, pointCount, onPoint(a.point, b.point), (vertex) => vertexPoints[vertex]!) },
    vertex: level(source.table.vertex, count * 3, () => (i) => i, (vertex) => vertex),
    primitive: level(source.table.primitive, count, () => (i) => i * 3, (vertex) => primitiveOf[vertex]!),
    detail: source.table.detail,
    pointGroups: masks(source.table.pointGroups, pointCount, onPoint(a.pointGroups, b.pointGroups), (vertex) => vertexPoints[vertex]!),
    primitiveGroups,
    topology: {
      vertexPoints: Int32Array.from(triangles),
      offsets: Int32Array.from({ length: count + 1 }, (_, i) => i * 3),
      kinds: new Uint8Array(count).fill(PRIMITIVE_KINDS.indexOf("poly")),
      closed: new Uint8Array(count).fill(1),
    },
  });
}

/** Weights of the corners p, q, r at x, zero for a corner x does not touch. */
function barycentric(x: Point3, p: Point3, q: Point3, r: Point3): Point3 {
  const area = (a: Point3, b: Point3, c: Point3): Point3 => {
    const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], [vx, vy, vz] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  };
  const n = area(p, q, r);
  const share = [area(x, q, r), area(p, x, r), area(p, q, x)].map((part) => Math.max(0, part[0] * n[0] + part[1] * n[1] + part[2] * n[2]));
  const total = share[0]! + share[1]! + share[2]!;
  if (!total) return [1, 0, 0];
  const kept = share.map((value) => (value / total < 1e-9 ? 0 : value));
  const sum = kept[0]! + kept[1]! + kept[2]!;
  return kept.map((value) => value / sum) as Point3;
}

/** Per primitive, everything it carries as text, or null when its points or vertices differ. Numbers compare to a part in 1e9. */
function faceKeys({ point, vertex, primitive, pointGroups, primitiveGroups, primitiveCount, topology }: Geometry): (string | null)[] {
  const reader = (attribute: AnyAttribute) => {
    const scale = isStringAttribute(attribute) ? 1e9 : (attribute.data as Float64Array).reduce((most, value) => Math.max(most, Math.abs(value)), 0) || 1;
    return (index: number) => Array.from(attribute.data.subarray(index * attribute.size, (index + 1) * attribute.size), (value) => Math.round((value / scale) * 1e9) + 0).join();
  };
  const readers = (set: AttributeSet, groups: Groups) => [
    ...Object.entries(set).filter(([name]) => set !== point || name !== "P").map(([, attribute]) => reader(attribute)),
    ...Object.values(groups).map((mask) => (index: number) => String(mask[index])),
  ];
  const onPoint = readers(point, pointGroups), onVertex = readers(vertex, {}), onPrimitive = readers(primitive, primitiveGroups);
  const key = (list: ((index: number) => string)[], index: number) => list.map((read) => read(index)).join("|");
  return Array.from({ length: primitiveCount }, (_, i) => {
    const corner = (v: number) => `${key(onPoint, topology.vertexPoints[v]!)}/${key(onVertex, v)}`;
    const first = corner(topology.offsets[i]!);
    if (onPoint.length + onVertex.length)
      for (let v = topology.offsets[i]! + 1; v < topology.offsets[i + 1]!; v += 1) if (corner(v) !== first) return null;
    return `${first}/${key(onPrimitive, i)}`;
  });
}

/**
 * The face number of each triangle: a triangle of that face. A flat face that
 * carries one value throughout is one number, so the kernel may retriangulate
 * it. Coplanar faces of different shells that carry the same share a number, so
 * flush solids join cleanly; divisions no other shell touches stay. Primitives
 * before and from `split` never share.
 */
function faceNumbers({ table, primitive, shell, flat }: Source, keys: readonly (string | null)[], split: number): number[] {
  const first = new Map<number, number>();
  primitive.forEach((of, triangle) => { if (!first.has(of)) first.set(of, triangle); });
  const position = positionReader(table);
  const { vertexPoints, offsets } = table.topology;
  let extent = 0;
  for (let point = 0; point < table.pointCount; point += 1) for (let axis = 0; axis < 3; axis += 1) extent = Math.max(extent, Math.abs(position(point, axis)));
  const planes = new Set(shell).size < 2 ? [] : [...first.keys()].filter((i) => flat[i] && keys[i] !== null).map((i) => {
    const area = faceAreaVector(table, i, position);
    const length = Math.hypot(...area) || 1;
    const n = area.map((value) => value / length) as Point3;
    const d = [0, 1, 2].reduce((sum, axis) => sum + n[axis]! * position(vertexPoints[offsets[i]!]!, axis), 0);
    // Coplanar faces have the same place on this line; others rarely do.
    return { i, n, d, key: `${i < split}${keys[i]}`, place: n[0] * 0.31 + n[1] * 0.47 + n[2] * 0.83 + (d / extent) * 0.61 };
  }).sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : x.place - y.place));
  const shared = new Map<number, number>();
  let groups: { plane: (typeof planes)[number]; members: number[] }[] = [];
  const close = () => {
    for (const { members } of groups)
      if (new Set(members.map((i) => shell[first.get(i)!])).size > 1) for (const i of members) shared.set(i, first.get(members[0]!)!);
  };
  for (const plane of planes) {
    if (groups[0] && groups[0].plane.key !== plane.key) { close(); groups = []; }
    let home: (typeof groups)[number] | undefined;
    for (let g = groups.length - 1; g >= 0 && !home && plane.place - groups[g]!.plane.place < 1e-8; g -= 1) {
      const { n, d } = groups[g]!.plane;
      let fits = n[0] * plane.n[0] + n[1] * plane.n[1] + n[2] * plane.n[2] > 0.999;
      for (let v = offsets[plane.i]!; fits && v < offsets[plane.i + 1]!; v += 1)
        fits = Math.abs([0, 1, 2].reduce((sum, axis) => sum + n[axis]! * position(vertexPoints[v]!, axis), -d)) <= 1e-10 * extent;
      if (fits) home = groups[g];
    }
    if (home) home.members.push(plane.i);
    else groups.push({ plane, members: [plane.i] });
  }
  close();
  return primitive.map((of, triangle) => (flat[of] && keys[of] !== null ? shared.get(of) ?? first.get(of)! : triangle));
}

/** One kernel solid per outer shell, each with the cavities inside it. */
function solidsOf({ table, corners, shell }: Source, numbers: readonly number[]): { shell: number; mesh: SolidMesh }[] {
  const position = positionReader(table);
  const members = new Map<number, number[]>();
  shell.forEach((of, triangle) => {
    const list = members.get(of);
    if (list) list.push(triangle);
    else members.set(of, [triangle]);
  });
  const local = new Int32Array(table.pointCount).fill(-1);
  return [...members].map(([of, list]) => {
    const used: number[] = [];
    const triangles = Uint32Array.from(list.flatMap((triangle) => [0, 1, 2].map((k) => {
      const point = table.topology.vertexPoints[corners[triangle * 3 + k]!]!;
      if (local[point]! < 0) local[point] = used.push(point) - 1;
      return local[point]!;
    })));
    const vertices = Float64Array.from({ length: used.length * 3 }, (_, i) => position(used[Math.floor(i / 3)]!, i % 3));
    for (const point of used) local[point] = -1;
    return { shell: of, mesh: { vertices, triangles, faces: Uint32Array.from(list, (triangle) => numbers[triangle]!) } };
  });
}

/** Per part, the outer shell it belongs to: itself, or for a cavity the smallest shell that holds all of it. */
function shellOwners(geometry: Geometry, { parts, partOfPrimitive }: MeshAnalysis, what: string): number[] {
  const position = positionReader(geometry);
  const at = (point: number): Point3 => [position(point, 0), position(point, 1), position(point, 2)];
  const { vertexPoints, offsets } = geometry.topology;
  const searches: SurfaceSearch[] = [];
  return parts.map((part, index) => {
    if (!part.cavity) return index;
    const beside = new Map<number, Set<number>>();
    partOfPrimitive.forEach((of, primitive) => {
      if (of !== index) return;
      let last = vertexPoints[offsets[primitive + 1]! - 1]!;
      for (let v = offsets[primitive]!; v < offsets[primitive + 1]!; v += 1) {
        const point = vertexPoints[v]!;
        for (const [from, to] of [[last, point], [point, last]] as const) beside.set(from, (beside.get(from) ?? new Set()).add(to));
        last = point;
      }
    });
    const holder = parts
      .map((_, shell) => shell)
      .filter((shell) => !parts[shell]!.cavity && [0, 1, 2].every((axis) =>
        parts[shell]!.bounds.min[axis]! <= part.bounds.min[axis]! && parts[shell]!.bounds.max[axis]! >= part.bounds.max[axis]!))
      .sort((x, y) => parts[x]!.volume! - parts[y]!.volume!)
      .find((shell) => {
        const chosen = parts.map((_, i) => i === shell);
        const search = searches[shell] ??= surfaceSearch(geometry, Uint8Array.from(partOfPrimitive, (of) => (of === shell ? 1 : 0)));
        return allInside(beside, at, search, (point) => windingNumber(geometry, partOfPrimitive, chosen, at, at(point)) > 0.499);
      });
    if (holder === undefined)
      geometryError("not-solid", `${what} has a cavity that no single part holds, near (${at([...beside.keys()][0]!).join(", ")}).`);
    return holder;
  });
}

/**
 * Whether every point is inside a shell. `inside` reads the whole shell, so it
 * is asked once for all points joined by edges too short to reach the shell:
 * nothing can cross it on the way from one to the next.
 */
function allInside(beside: ReadonlyMap<number, ReadonlySet<number>>, at: (point: number) => Point3, shell: SurfaceSearch, inside: (point: number) => boolean): boolean {
  const length = (from: number, to: number): number => {
    const [a, b] = [at(from), at(to)];
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  };
  const clear = new Map<number, number>();
  for (const [point, others] of beside) {
    const longest = [...others].reduce((most, other) => Math.max(most, length(point, other)), 0);
    clear.set(point, (shell.nearest(at(point), longest)?.distance ?? Infinity) * (1 - 1e-9));
  }
  const known = new Set<number>();
  for (const start of beside.keys()) {
    if (known.has(start)) continue;
    if (!inside(start)) return false;
    known.add(start);
    const open = [start];
    for (let point = open.pop(); point !== undefined; point = open.pop())
      for (const other of beside.get(point)!)
        if (!known.has(other) && length(point, other) < Math.max(clear.get(point)!, clear.get(other)!)) {
          known.add(other);
          open.push(other);
        }
  }
  return true;
}

/** Every face as triangles, by vertex. */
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
  perFace.forEach((list, primitive) => {
    for (const corners of list) {
      for (const corner of corners) triangles.push(offsets[primitive]! + corner);
      primitives.push(primitive);
    }
  });
  return { triangles, primitives, flat };
}

/** Twice the signed area of a triangle. */
function turn(a: Point2, b: Point2, c: Point2): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}
