import { createGeometry, isStringAttribute, POSITION_ATTRIBUTE, PRIMITIVE_KINDS, type AttributeSet, type Geometry, type Groups } from "@cascade/contracts";

import { weighted, type Weights } from "./blend.js";
import { disjointSets } from "./disjointSets.js";
import { isFace, positionReader } from "./faces.js";
import { loosePointMask } from "./primitives.js";
import { surfaceSearch, triangles, type SurfaceSearch } from "./surface.js";

/** How far a point may go: anywhere on its surface, along its line, or nowhere. */
export const FREE = 0;
export const LINE = 1;
export const FIXED = 2;

export interface TriangleMeshOptions {
  /** A primitive mask: only these faces are worked on, and the rest keep their points. */
  readonly group?: Uint8Array;
  /** Hold the lines where a group, a primitive attribute or a vertex attribute changes. */
  readonly seams: boolean;
  /** Hold edges that bend by more than this many degrees, and corners of a line that do. */
  readonly creaseAngle?: number;
}

type Triple = readonly [number, number, number];
/** Three elements of the source and a weight for each. */
interface Sample {
  readonly from: Triple;
  readonly weights: Weights;
}
const only = (element: number): Sample => ({ from: [element, element, element], weights: [1, 0, 0] });

/** An edge's name, the same from both ends. */
const KEY = 2 ** 26;
const keyOf = (a: number, b: number): number => Math.min(a, b) * KEY + Math.max(a, b);
/** A triangle thinner than this, height over length, is not made out of a better one. */
const THINNEST = 1e-4;
/** The least cosine between a triangle's old and new normal. */
const TURN = 0.2;
/** How far into its triangle a corner looks, to land on the right side of a seam. */
const INWARDS = 1e-3;

/**
 * The faces of a geometry as triangles that can be split, merged and flipped
 * without opening a closed surface or turning part of it over. Open edges,
 * seams and creases are lines: their points only ever move along them. When
 * done, `build` reads attributes and groups back off the original surface.
 */
export class TriangleMesh {
  /** Three numbers per point. */
  readonly at: number[] = [];
  /** Three points per triangle; -1 for one that is gone. */
  readonly corners: number[] = [];
  /** The triangles around each point. */
  readonly around: number[][];
  readonly state: number[];
  /** The edges that are lines, each with the number of the line it is part of. */
  readonly lines = new Map<number, number>();
  /** Edges shared with a face that is not worked on. */
  private readonly locked = new Set<number>();
  /** The patch between lines that a triangle belongs to. */
  private readonly region: number[] = [];
  private readonly primitive: number[] = [];
  private readonly vertices: number[] = [];
  private readonly others: number[] = [];
  private readonly segments = new Map<number, number[]>();
  private readonly patches = new Map<number, number[]>();
  private readonly searches = new Map<string, SurfaceSearch>();
  /** Triangles left. */
  count = 0;

  constructor(private readonly source: Geometry, private readonly options: TriangleMeshOptions) {
    const { topology, pointCount, primitiveCount } = source;
    const { vertexPoints, offsets } = topology;
    const position = positionReader(source);
    for (let point = 0; point < pointCount; point += 1) for (let axis = 0; axis < 3; axis += 1) this.at.push(position(point, axis));
    this.around = Array.from({ length: pointCount }, () => []);
    this.state = new Array<number>(pointCount).fill(FREE);
    for (let primitive = 0; primitive < primitiveCount; primitive += 1) {
      const [start, end] = [offsets[primitive]!, offsets[primitive + 1]!];
      if (!isFace(source, primitive) || (options.group && !options.group[primitive])) {
        this.others.push(primitive);
        for (let vertex = start; vertex < end; vertex += 1) {
          this.state[vertexPoints[vertex]!] = FIXED;
          this.locked.add(keyOf(vertexPoints[vertex]!, vertexPoints[vertex + 1 === end ? start : vertex + 1]!));
        }
        continue;
      }
      for (const triangle of triangles(source, primitive, (vertex) => this.place(vertexPoints[vertex]!), true)) {
        const [a, b, c] = triangle.map((vertex) => vertexPoints[vertex]!) as [number, number, number];
        // An outline that touches itself: this one has no inside and no sides of its own.
        if (a === b || b === c || c === a) continue;
        this.add(a, b, c, -1, primitive);
        this.vertices.push(...triangle);
      }
    }
    this.findLines();
  }

  place(point: number): number[] {
    return [this.at[point * 3]!, this.at[point * 3 + 1]!, this.at[point * 3 + 2]!];
  }

  distance(a: number, b: number): number {
    return Math.hypot(this.at[a * 3]! - this.at[b * 3]!, this.at[a * 3 + 1]! - this.at[b * 3 + 1]!, this.at[a * 3 + 2]! - this.at[b * 3 + 2]!);
  }

  /** The points at the other end of a point's edges. */
  neighbours(point: number): number[] {
    const found: number[] = [];
    for (const triangle of this.around[point]!)
      for (let corner = triangle * 3; corner < triangle * 3 + 3; corner += 1) {
        const other = this.corners[corner]!;
        if (other !== point && !found.includes(other)) found.push(other);
      }
    return found;
  }

  /** The neighbours a line leads to. */
  along(point: number): number[] {
    return this.neighbours(point).filter((other) => this.isLine(point, other));
  }

  isLine(a: number, b: number): boolean {
    return this.lines.has(keyOf(a, b));
  }

  /** The triangles on an edge. */
  facesOn(a: number, b: number): number[] {
    return this.around[a]!.filter((triangle) => this.has(triangle, b));
  }

  /** Every edge once, as pairs. */
  edges(): [number, number][] {
    const found: [number, number][] = [];
    this.around.forEach((_, a) => {
      if (this.around[a]!.length > 0) for (const b of this.neighbours(a)) if (a < b) found.push([a, b]);
    });
    return found;
  }

  /** The corner of a triangle that is on neither end of an edge. */
  opposite(triangle: number, a: number, b: number): number {
    return [0, 1, 2].map((corner) => this.corners[triangle * 3 + corner]!).find((point) => point !== a && point !== b)!;
  }

  /**
   * Which place the two ends of an edge may merge at: one of them, or -1 for
   * any place between. Undefined when they must stay apart.
   */
  meeting(a: number, b: number): number | undefined {
    const [one, other] = [this.state[a]!, this.state[b]!];
    const looseEnds = this.isLine(a, b) ? LINE : FREE;
    if (one > looseEnds && other > looseEnds) return undefined;
    const place = one > looseEnds ? a : other > looseEnds ? b : -1;
    return this.staysWhole(a, b) ? place : undefined;
  }

  /** Whether merging an edge leaves the same surface: no triangles on top of each other, nothing pinched. */
  private staysWhole(a: number, b: number): boolean {
    const faces = this.facesOn(a, b);
    const across = faces.map((triangle) => this.opposite(triangle, a, b));
    const beside = this.neighbours(b);
    if (this.neighbours(a).filter((point) => beside.includes(point)).length !== across.length) return false;
    const line = this.isLine(a, b);
    if (across.some((point) => this.around[point]!.length < 2 || (line && this.isLine(a, point) && this.isLine(b, point)))) return false;
    const covers = (point: number, other: number): boolean =>
      this.around[point]!.some((triangle) => !this.has(triangle, other) && across.filter((end) => this.has(triangle, end)).length === 2);
    return !(covers(a, b) && covers(b, a));
  }

  /** Whether a point can be put somewhere else without turning a triangle over; ones that hold `except` do not count. */
  canMove(point: number, to: readonly number[], except = -1): boolean {
    for (const triangle of this.around[point]!) {
      if (except >= 0 && this.has(triangle, except)) continue;
      const slot = [0, 1, 2].find((corner) => this.corners[triangle * 3 + corner] === point)!;
      const [b, c] = [this.corners[triangle * 3 + ((slot + 1) % 3)]!, this.corners[triangle * 3 + ((slot + 2) % 3)]!];
      if (!this.keepsFacing(this.place(point), to, b, c)) return false;
    }
    return true;
  }

  private keepsFacing(from: readonly number[], to: readonly number[], b: number, c: number): boolean {
    const [p, q] = [this.place(b), this.place(c)];
    const before = facing(from, p, q);
    const after = facing(to, p, q);
    if (after.size === 0) return false;
    if (before.size === 0) return true;
    const turn = before.normal[0]! * after.normal[0]! + before.normal[1]! * after.normal[1]! + before.normal[2]! * after.normal[2]!;
    return turn > TURN * before.size * after.size && (after.shape > THINNEST || after.shape >= before.shape);
  }

  move(point: number, to: readonly number[]): void {
    for (let axis = 0; axis < 3; axis += 1) this.at[point * 3 + axis] = to[axis]!;
  }

  /** Merge an edge into its end `keep`, at a place `meeting` and `canMove` allowed. */
  merge(keep: number, gone: number, to: readonly number[]): void {
    for (const other of this.along(gone)) {
      const key = keyOf(gone, other);
      if (other !== keep) this.lines.set(keyOf(keep, other), this.lines.get(key)!);
      this.lines.delete(key);
    }
    for (const triangle of this.facesOn(keep, gone)) this.remove(triangle);
    for (const triangle of this.around[gone]!) {
      for (let corner = triangle * 3; corner < triangle * 3 + 3; corner += 1) if (this.corners[corner] === gone) this.corners[corner] = keep;
      this.around[keep]!.push(triangle);
    }
    this.around[gone] = [];
    this.move(keep, to);
  }

  /**
   * Whether an edge may be split: only the longest of its triangles, so that all
   * edges made are shorter. Beside a locked edge it would otherwise never end.
   */
  canSplit(a: number, b: number): boolean {
    const most = this.distance(a, b) * (1 + 1e-9);
    return !this.locked.has(keyOf(a, b)) && this.facesOn(a, b).every((triangle) => {
      const across = this.opposite(triangle, a, b);
      return this.distance(a, across) <= most && this.distance(b, across) <= most;
    });
  }

  /** Put a point in the middle of an edge. */
  split(a: number, b: number): number {
    const middle = this.around.push([]) - 1;
    const line = this.lines.get(keyOf(a, b));
    this.state.push(line === undefined ? FREE : LINE);
    for (let axis = 0; axis < 3; axis += 1) this.at.push((this.at[a * 3 + axis]! + this.at[b * 3 + axis]!) / 2);
    if (line !== undefined) {
      this.lines.delete(keyOf(a, b));
      this.lines.set(keyOf(a, middle), line);
      this.lines.set(keyOf(b, middle), line);
    }
    for (const triangle of this.facesOn(a, b)) {
      const points = [0, 1, 2].map((corner) => this.corners[triangle * 3 + corner]!);
      this.remove(triangle);
      for (const end of [a, b]) {
        const [p, q, r] = points.map((point) => (point === end ? middle : point)) as [number, number, number];
        this.add(p, q, r, this.region[triangle]!, this.primitive[triangle]!);
      }
    }
    return middle;
  }

  /** Turn the edge between two triangles to join their far corners, if the surface allows. */
  flip(a: number, b: number): boolean {
    const faces = this.facesOn(a, b);
    if (faces.length !== 2 || this.isLine(a, b)) return false;
    const [c, d] = faces.map((triangle) => this.opposite(triangle, a, b)) as [number, number];
    if (c === d || this.facesOn(c, d).length > 0) return false;
    // Both new triangles must face like both old ones: a to d in the first, b to c in the second.
    const [pa, pb, pc, pd] = [a, b, c, d].map((point) => this.place(point));
    const first = this.follows(faces[0]!, a, b);
    const old = [first ? facing(pa!, pb!, pc!) : facing(pb!, pa!, pc!), first ? facing(pb!, pa!, pd!) : facing(pa!, pb!, pd!)];
    const made = [first ? facing(pa!, pd!, pc!) : facing(pa!, pc!, pd!), first ? facing(pb!, pc!, pd!) : facing(pb!, pd!, pc!)];
    const worst = Math.min(...old.map(({ shape }) => shape));
    for (const { normal, size, shape } of made)
      if (size === 0 || (shape < THINNEST && shape < worst) || old.some((was) => was.size > 0 && was.normal.reduce((sum, value, axis) => sum + value * normal[axis]!, 0) <= 0.5 * was.size * size)) return false;
    const [region, primitive] = [this.region[faces[0]!]!, this.primitive[faces[0]!]!];
    for (const triangle of faces) this.remove(triangle);
    this.add(a, first ? d : c, first ? c : d, region, primitive);
    this.add(b, first ? c : d, first ? d : c, region, primitive);
    return true;
  }

  /** The closest place to `place` on the part of the original surface, or the line, that a point belongs to. */
  original(point: number, place: readonly number[]): readonly number[] | undefined {
    return this.originalAt(point, place)?.at;
  }

  private originalAt(point: number, place: readonly number[]): { at: readonly number[]; sample: Sample } | undefined {
    const line = this.state[point] === LINE ? this.lines.get(keyOf(point, this.along(point)[0]!)) : undefined;
    const elements = line === undefined ? this.patches.get(this.region[this.around[point]![0]!]!)! : this.segments.get(line)!;
    const hit = this.search(line === undefined ? this.region[this.around[point]![0]!]! : line, elements, line !== undefined).nearest(place);
    if (!hit) return undefined;
    const { vertexPoints } = this.source.topology;
    const from = hit.vertices.map((slot) => (line === undefined ? vertexPoints[elements[slot]!]! : elements[slot]!)) as [number, number, number];
    return { at: hit.at, sample: { from, weights: hit.weights } };
  }

  /** A search over one patch or line of the original, so that a thin wall is not mistaken for its other side. */
  private search(number: number, elements: readonly number[], line: boolean): SurfaceSearch {
    const key = `${line ? "line" : "patch"} ${number}`;
    let search = this.searches.get(key);
    if (!search) {
      const position = positionReader(this.source);
      const { vertexPoints } = this.source.topology;
      const count = elements.length / 3;
      const data = Float64Array.from({ length: elements.length * 3 }, (_, index) => {
        const element = elements[Math.floor(index / 3)]!;
        return position(line ? element : vertexPoints[element]!, index % 3);
      });
      search = surfaceSearch(createGeometry({
        pointCount: elements.length,
        point: { [POSITION_ATTRIBUTE]: { storage: "f64", size: 3, data } },
        topology: {
          vertexPoints: Int32Array.from(elements, (_, index) => index),
          offsets: Int32Array.from({ length: count + 1 }, (_, index) => index * 3),
          kinds: new Uint8Array(count).fill(PRIMITIVE_KINDS.indexOf("poly")),
          closed: new Uint8Array(count).fill(1),
        },
      }));
      this.searches.set(key, search);
    }
    return search;
  }

  /** The result as a geometry. It has no `N`: the surface that described is gone. */
  build(): Geometry {
    const { source, options } = this;
    const { vertexPoints, offsets, kinds, closed } = source.topology;
    const position = positionReader(source);
    const stays = (point: number): boolean => point < source.pointCount && [0, 1, 2].every((axis) => this.at[point * 3 + axis] === position(point, axis));

    const loose = loosePointMask(source);
    const kept = new Uint8Array(this.around.length);
    for (const primitive of this.others) for (let vertex = offsets[primitive]!; vertex < offsets[primitive + 1]!; vertex += 1) kept[vertexPoints[vertex]!] = 1;
    const renumbered = new Int32Array(this.around.length);
    const points: Sample[] = [];
    const places: number[] = [];
    this.around.forEach((triangles, point) => {
      if (triangles.length === 0 && !kept[point] && !loose[point]) return;
      const sample = stays(point) ? undefined : this.originalAt(point, this.place(point))?.sample;
      renumbered[point] = points.push(sample ?? only(Math.min(point, source.pointCount - 1))) - 1;
      places.push(...this.place(point));
    });

    const newPoints: number[] = [];
    const newOffsets = [0];
    const vertices: Sample[] = [];
    const primitives: Sample[] = [];
    for (const primitive of this.others) {
      for (let vertex = offsets[primitive]!; vertex < offsets[primitive + 1]!; vertex += 1) {
        newPoints.push(renumbered[vertexPoints[vertex]!]!);
        vertices.push(only(vertex));
      }
      newOffsets.push(newPoints.length);
      primitives.push(only(primitive));
    }
    const named = (set: AttributeSet): boolean => Object.keys(set).some((name) => name !== "N");
    const hasVertices = named(source.vertex);
    const mixed = !options.seams && (named(source.primitive) || Object.keys(source.primitiveGroups).length > 0);
    for (let triangle = 0; triangle * 3 < this.corners.length; triangle += 1) {
      if (this.corners[triangle * 3]! < 0) continue;
      const own = [0, 1, 2].map((corner) => this.corners[triangle * 3 + corner]!);
      newPoints.push(...own.map((point) => renumbered[point]!));
      newOffsets.push(newPoints.length);
      const from = [0, 1, 2].map((corner) => this.vertices[triangle * 3 + corner]!);
      const same = own.every((point, corner) => stays(point) && from[corner] !== undefined && vertexPoints[from[corner]!] === point);
      const region = this.region[triangle]!;
      const patch = this.patches.get(region)!;
      const centre = [0, 1, 2].map((axis) => own.reduce((sum, point) => sum + this.at[point * 3 + axis]!, 0) / 3);
      const hit = mixed && !same ? this.search(region, patch, false).nearest(centre) : undefined;
      primitives.push(only(hit ? this.primitive[this.firstOf(region)[hit.primitive]!]! : this.primitive[triangle]!));
      own.forEach((point, corner) => {
        if (same || !hasVertices) return void vertices.push(only(same ? from[corner]! : 0));
        const place = this.place(point);
        const landed = this.search(region, patch, false).nearest(place.map((value, axis) => value + (centre[axis]! - value) * INWARDS))!;
        const around = landed.vertices.map((slot) => patch[slot]!) as [number, number, number];
        const [a, b, c] = around.map((vertex) => [0, 1, 2].map((axis) => position(vertexPoints[vertex]!, axis)));
        vertices.push({ from: around, weights: weightsAt(place, a!, b!, c!) });
      });
    }

    const attributes = (set: AttributeSet, samples: readonly Sample[]): AttributeSet =>
      Object.fromEntries(Object.entries(set).filter(([name]) => name !== "N").map(([name, attribute]) =>
        [name, weighted(attribute, samples.length, (index, corner) => samples[index]!.from[corner]!, (index) => samples[index]!.weights)]));
    const groups = (set: Groups, samples: readonly Sample[]): Groups =>
      Object.fromEntries(Object.entries(set).map(([name, mask]) => [name, Uint8Array.from(samples, ({ from, weights }) => mask[from[weights.indexOf(Math.max(...weights))]!]!)]));
    const storage = source.point[POSITION_ATTRIBUTE]?.storage === "f32" ? "f32" : "f64";
    const poly = PRIMITIVE_KINDS.indexOf("poly");
    return createGeometry({
      pointCount: points.length,
      point: { ...attributes(source.point, points), [POSITION_ATTRIBUTE]: { storage, size: 3, data: storage === "f32" ? Float32Array.from(places) : Float64Array.from(places) } },
      vertex: attributes(source.vertex, vertices),
      primitive: attributes(source.primitive, primitives),
      detail: source.detail,
      topology: {
        vertexPoints: Int32Array.from(newPoints),
        offsets: Int32Array.from(newOffsets),
        kinds: Uint8Array.from(primitives, (_, index) => (index < this.others.length ? kinds[this.others[index]!]! : poly)),
        closed: Uint8Array.from(primitives, (_, index) => (index < this.others.length ? closed[this.others[index]!]! : 1)),
      },
      pointGroups: groups(source.pointGroups, points),
      primitiveGroups: groups(source.primitiveGroups, primitives),
    });
  }

  private has(triangle: number, point: number): boolean {
    const { corners } = this;
    return corners[triangle * 3] === point || corners[triangle * 3 + 1] === point || corners[triangle * 3 + 2] === point;
  }

  /** Whether a triangle runs from a to b, not back. */
  private follows(triangle: number, a: number, b: number): boolean {
    return [0, 1, 2].some((corner) => this.corners[triangle * 3 + corner] === a && this.corners[triangle * 3 + ((corner + 1) % 3)] === b);
  }

  private add(a: number, b: number, c: number, region: number, primitive: number): void {
    const triangle = this.corners.push(a, b, c) / 3 - 1;
    this.region.push(region);
    this.primitive.push(primitive);
    for (const point of [a, b, c]) this.around[point]!.push(triangle);
    this.count += 1;
  }

  private remove(triangle: number): void {
    for (let corner = triangle * 3; corner < triangle * 3 + 3; corner += 1) {
      const list = this.around[this.corners[corner]!]!;
      list.splice(list.indexOf(triangle), 1);
      this.corners[corner] = -1;
    }
    this.count -= 1;
  }

  /** Find the lines, the patches between them, and which points are bound to either. */
  private findLines(): void {
    const { source, options, state, lines } = this;
    const total = this.region.length;
    const { vertexPoints } = source.topology;
    const limit = options.creaseAngle === undefined ? -2 : Math.cos((options.creaseAngle * Math.PI) / 180);
    const normals = Array.from({ length: total }, (_, triangle) => {
      const [a, b, c] = [0, 1, 2].map((corner) => this.place(this.corners[triangle * 3 + corner]!));
      return facing(a!, b!, c!);
    });
    const kindOf = options.seams ? primitiveKinds(source) : undefined;
    const numbers = Object.entries(source.vertex).filter(([name]) => name !== "N").map(([, attribute]) => attribute);
    const agree = (one: number, other: number): boolean =>
      numbers.every((attribute) => {
        const size = isStringAttribute(attribute) ? 1 : attribute.size;
        for (let part = 0; part < size; part += 1) {
          const [x, y] = [attribute.data[one * size + part]!, attribute.data[other * size + part]!];
          if (Math.abs(x - y) > 1e-5 * Math.max(1, Math.abs(x))) return false;
        }
        return true;
      });
    const vertexAt = (triangle: number, point: number): number => [0, 1, 2].map((corner) => this.vertices[triangle * 3 + corner]!).find((vertex) => vertexPoints[vertex] === point)!;

    const patches = disjointSets(total);
    const edges: [number, number][] = [];
    for (const [a, b] of this.edges()) {
      const faces = this.facesOn(a, b);
      const [f, g] = faces as [number, number];
      const smooth =
        faces.length === 2 &&
        this.follows(f, a, b) !== this.follows(g, a, b) &&
        (!kindOf || (kindOf[this.primitive[f]!] === kindOf[this.primitive[g]!] && [a, b].every((point) => agree(vertexAt(f, point), vertexAt(g, point))))) &&
        (limit < -1 || normals[f]!.normal.reduce((sum, value, axis) => sum + value * normals[g]!.normal[axis]!, 0) >= limit * normals[f]!.size * normals[g]!.size);
      if (smooth) patches.join(f, g);
      else {
        lines.set(keyOf(a, b), edges.length);
        edges.push([a, b]);
      }
    }
    for (let triangle = 0; triangle < total; triangle += 1) {
      const region = (this.region[triangle] = patches.find(triangle));
      const list = this.patches.get(region);
      const own = this.vertices.slice(triangle * 3, triangle * 3 + 3);
      if (list) list.push(...own);
      else this.patches.set(region, own);
      const members = this.members.get(region);
      if (members) members.push(triangle);
      else this.members.set(region, [triangle]);
    }

    const joined = disjointSets(edges.length);
    this.around.forEach((triangles, point) => {
      if (triangles.length === 0 || state[point] === FIXED) return;
      const ends = this.along(point);
      state[point] = ends.length === 0 && this.fans(point) === 1 ? FREE : ends.length === 2 && this.fans(point) <= 2 && !this.bends(point, ends, limit) ? LINE : FIXED;
      if (state[point] === LINE) joined.join(lines.get(keyOf(point, ends[0]!))!, lines.get(keyOf(point, ends[1]!))!);
    });
    edges.forEach(([a, b], edge) => {
      const line = joined.find(edge);
      lines.set(keyOf(a, b), line);
      const list = this.segments.get(line);
      if (list) list.push(a, b, b);
      else this.segments.set(line, [a, b, b]);
    });
  }

  private readonly members = new Map<number, number[]>();
  private firstOf(region: number): readonly number[] {
    return this.members.get(region)!;
  }

  /** How many runs of triangles meet at a point, where a line or a pinch ends a run. */
  private fans(point: number): number {
    const left = new Set(this.around[point]);
    let runs = 0;
    for (const start of left) {
      runs += 1;
      const queue = [start];
      left.delete(start);
      for (const triangle of queue)
        for (const other of left)
          if ([0, 1, 2].some((corner) => {
            const shared = this.corners[triangle * 3 + corner]!;
            return shared !== point && this.has(other, shared) && !this.isLine(point, shared);
          })) {
            left.delete(other);
            queue.push(other);
          }
    }
    return runs;
  }

  private bends(point: number, [a, b]: readonly number[], limit: number): boolean {
    if (limit < -1) return false;
    const [from, here, to] = [this.place(a!), this.place(point), this.place(b!)];
    const turn = here.reduce((sum, value, axis) => sum + (value - from[axis]!) * (to[axis]! - value), 0);
    return turn < limit * this.distance(a!, point) * this.distance(point, b!);
  }
}

/** Twice a triangle's area along its normal, that as a length, and its height over its longest side. */
function facing(a: readonly number[], b: readonly number[], c: readonly number[]): { normal: Triple; size: number; shape: number } {
  const [ux, uy, uz] = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
  const [vx, vy, vz] = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
  const normal: Triple = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  const size = Math.hypot(normal[0], normal[1], normal[2]);
  const longest = Math.max(ux * ux + uy * uy + uz * uz, vx * vx + vy * vy + vz * vz, (ux - vx) ** 2 + (uy - vy) ** 2 + (uz - vz) ** 2);
  return { normal, size, shape: longest > 0 ? size / longest : 0 };
}

/** A place in a triangle as a weight per corner; one outside is brought in. */
function weightsAt(place: readonly number[], a: readonly number[], b: readonly number[], c: readonly number[]): Weights {
  const { normal, size } = facing(a, b, c);
  if (size === 0) return [1, 0, 0];
  const share = (p: readonly number[], q: readonly number[]): number =>
    Math.max(0, facing(place, p, q).normal.reduce((sum, value, axis) => sum + value * normal[axis]!, 0) / (size * size));
  const [u, v, w] = [share(b, c), share(c, a), share(a, b)];
  const sum = u + v + w;
  return [u / sum, v / sum, w / sum];
}

/** A number per primitive, the same where every attribute and group is. */
function primitiveKinds(geometry: Geometry): Int32Array {
  const sets = Object.entries(geometry.primitive).filter(([name]) => name !== "N").map(([, attribute]) => attribute);
  const masks = Object.values(geometry.primitiveGroups);
  const seen = new Map<string, number>();
  return Int32Array.from({ length: geometry.primitiveCount }, (_, primitive) => {
    const key = [
      ...sets.map((attribute) => {
        const size = isStringAttribute(attribute) ? 1 : attribute.size;
        return attribute.data.slice(primitive * size, primitive * size + size).join();
      }),
      ...masks.map((mask) => mask[primitive]),
    ].join("|");
    if (!seen.has(key)) seen.set(key, seen.size);
    return seen.get(key)!;
  });
}
