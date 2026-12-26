import { attributeArray, createGeometry, isStringAttribute, POSITION_ATTRIBUTE, type AnyAttribute, type AttributeSet, type Geometry } from "@cascade/contracts";

import { seededRandom } from "../seed.js";
import { geometryError, numericAttribute } from "./attributes.js";
import { faceAreaVector, isFace, positionReader } from "./faces.js";
import { along, dot } from "./rebuild.js";
import { cross, unit } from "./vectors.js";

export interface ScatterOptions {
  /** Exactly this many points; leave out to use `density`. */
  readonly count?: number;
  /** Points per unit of area. */
  readonly density?: number;
  /** A point or primitive number that makes some places denser than others. */
  readonly densityAttribute?: string;
  readonly seed?: number;
  /** Keep points apart instead of leaving clumps and gaps. */
  readonly even?: boolean;
  /** A primitive mask: only these faces get points. */
  readonly group?: Uint8Array;
}

const MOST_POINTS = 5_000_000;
/** Places tried for each evenly spaced point; the emptiest wins. */
const CANDIDATES = 12;

/** Where a point landed: a triangle's three vertices, its face, and a weight for each. */
interface Landing {
  readonly triangle: number;
  readonly weights: readonly [number, number, number];
  readonly at: readonly number[];
}

/**
 * Scatter points over the faces. Point and vertex attributes are read where a
 * point lands, primitive ones from its face, and `N` is the surface's normal.
 * A point depends on the seed and its own number only, so raising the count
 * adds points and leaves the earlier ones where they were.
 */
export function scatterGeometry(geometry: Geometry, options: ScatterOptions = {}): Geometry {
  const { density = 1, densityAttribute = "", seed = 0, even = true, group } = options;
  const position = positionReader(geometry);
  const { vertexPoints } = geometry.topology;
  const place = (vertex: number): number[] => [0, 1, 2].map((axis) => position(vertexPoints[vertex]!, axis));

  const name = densityAttribute.trim();
  const level = name in geometry.point ? "point" : "primitive";
  const densities = name ? numericAttribute(geometry[level][name], `${level}.${name}`, [1]) : undefined;
  if (name && !densities && geometry.pointCount > 0) geometryError("scatter-density", `there is no point or primitive attribute "${name}" to use as density`);
  const densityOf = (vertex: number, primitive: number): number => (densities ? Math.max(0, densities.data[level === "point" ? vertexPoints[vertex]! : primitive]!) : 1);

  const corners: number[] = [];
  const faces: number[] = [];
  const reach: number[] = [];
  let expected = 0;
  let area = 0;
  for (let primitive = 0; primitive < geometry.primitiveCount; primitive += 1) {
    if (!isFace(geometry, primitive) || (group && !group[primitive])) continue;
    for (const triangle of triangles(geometry, primitive, place)) {
      const [a, b, c] = triangle.map(place) as [number[], number[], number[]];
      const size = Math.hypot(...cross(along(b, a, -1), along(c, a, -1))) / 2;
      const weights = triangle.map((vertex) => densityOf(vertex, primitive));
      if (!(size > 0) || Math.max(...weights) === 0) continue;
      corners.push(...triangle);
      faces.push(primitive);
      // Drawn by the densest corner, then thinned to the density where it lands.
      reach.push((reach[reach.length - 1] ?? 0) + size * Math.max(...weights));
      expected += (size * (weights[0]! + weights[1]! + weights[2]!)) / 3;
      area += size;
    }
  }
  const wanted = options.count ?? Math.round(expected * density);
  if (!Number.isFinite(wanted) || wanted < 0 || !Number.isSafeInteger(wanted)) geometryError("scatter-count", `the number of points must be a whole number of at least 0; got ${wanted}`);
  if (wanted > MOST_POINTS) geometryError("scatter-count", `${wanted} points is more than Scatter makes at once (${MOST_POINTS}); lower the count or density`);
  const count = faces.length === 0 ? 0 : wanted;

  const densityAt = (triangle: number, weights: readonly number[]): number =>
    weights.reduce((sum, weight, corner) => sum + weight * densityOf(corners[triangle * 3 + corner]!, faces[triangle]!), 0);
  const land = (random: () => number): Landing => {
    for (let attempt = 0; ; attempt += 1) {
      const target = random() * reach[reach.length - 1]!;
      let low = 0;
      let high = reach.length - 1;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (reach[middle]! > target) high = middle;
        else low = middle + 1;
      }
      const root = Math.sqrt(random());
      const share = random();
      const weights = [1 - root, root * (1 - share), root * share] as const;
      const densest = Math.max(...[0, 1, 2].map((corner) => densityOf(corners[low * 3 + corner]!, faces[low]!)));
      if (densities && attempt < 100 && random() * densest > densityAt(low, weights)) continue;
      const at = weights.reduce((sum, weight, corner) => along(sum, place(corners[low * 3 + corner]!), weight), [0, 0, 0] as number[]);
      return { triangle: low, weights, at };
    }
  };

  const landings: Landing[] = [];
  let cells = new Map<string, number[]>();
  let side = 0;
  const keyOf = (at: readonly number[], dx = 0, dy = 0, dz = 0): string => `${Math.floor(at[0]! / side) + dx},${Math.floor(at[1]! / side) + dy},${Math.floor(at[2]! / side) + dz}`;
  const store = (index: number): void => {
    const key = keyOf(landings[index]!.at);
    const cell = cells.get(key);
    if (cell) cell.push(index);
    else cells.set(key, [index]);
  };
  /** Distance to the nearest point so far, up to one cell. */
  const room = (at: readonly number[]): number => {
    let nearest = side;
    for (let dx = -1; dx <= 1; dx += 1)
      for (let dy = -1; dy <= 1; dy += 1)
        for (let dz = -1; dz <= 1; dz += 1)
          for (const index of cells.get(keyOf(at, dx, dy, dz)) ?? []) {
            const other = landings[index]!.at;
            nearest = Math.min(nearest, Math.hypot(at[0]! - other[0]!, at[1]! - other[1]!, at[2]! - other[2]!));
          }
    return nearest;
  };
  for (let index = 0; index < count; index += 1) {
    const random = seededRandom(Math.imul(seed + 1, 0x9e3779b1) ^ Math.imul(index + 1, 0x85ebca6b));
    let best = land(random);
    if (even) {
      // Cells follow the spacing so far, never the final count, or the count would move early points.
      if ((index & (index - 1)) === 0) {
        side = 2 * Math.sqrt(area / Math.max(1, index));
        cells = new Map();
        landings.forEach((_, earlier) => store(earlier));
      }
      const score = ({ at, triangle, weights }: Landing): number => room(at) * (densities ? Math.sqrt(densityAt(triangle, weights)) : 1);
      let most = score(best);
      for (let tried = 1; tried < CANDIDATES; tried += 1) {
        const candidate = land(random);
        const free = score(candidate);
        if (free > most) [best, most] = [candidate, free];
      }
    }
    landings.push(best);
    if (even) store(index);
  }

  const sample = (set: AttributeSet, elementOf: (vertex: number, triangle: number) => number): AttributeSet =>
    Object.fromEntries(Object.entries(set).map(([key, attribute]) => [key, blended(attribute, landings, (triangle, corner) => elementOf(corners[triangle * 3 + corner]!, triangle))]));
  const point = sample(geometry.point, (vertex) => vertexPoints[vertex]!);
  const vertex = sample(geometry.vertex, (corner) => corner);
  const primitive = sample(geometry.primitive, (_, triangle) => faces[triangle]!);
  const given = [vertex.N, point.N].find((normal) => normal && !isStringAttribute(normal) && normal.size === 3);
  const normals = new Float64Array(count * 3);
  landings.forEach(({ triangle }, index) => {
    const smooth = given && !isStringAttribute(given) ? unit([0, 1, 2].map((axis) => given.data[index * 3 + axis]!)) : undefined;
    normals.set(smooth ?? unit(faceAreaVector(geometry, faces[triangle]!, position)) ?? [0, 0, 1], index * 3);
  });
  const places = new Float64Array(count * 3);
  landings.forEach(({ at }, index) => places.set(at, index * 3));
  return createGeometry({
    pointCount: count,
    point: {
      ...primitive,
      ...vertex,
      ...point,
      [POSITION_ATTRIBUTE]: { storage: "f64", size: 3, data: places },
      N: { storage: "f64", size: 3, data: normals },
    },
    detail: geometry.detail,
  });
}

/** Three elements by weight; text and whole numbers come from the nearest. */
function blended(attribute: AnyAttribute, landings: readonly Landing[], elementOf: (triangle: number, corner: number) => number): AnyAttribute {
  const nearest = ({ triangle, weights }: Landing): number => elementOf(triangle, weights.indexOf(Math.max(...weights)));
  if (isStringAttribute(attribute)) return { ...attribute, data: Int32Array.from(landings, (landing) => attribute.data[nearest(landing)]!) };
  const { size, storage, data } = attribute;
  const out = attributeArray(storage, size * landings.length);
  const whole = storage !== "f32" && storage !== "f64";
  landings.forEach((landing, index) => {
    for (let part = 0; part < size; part += 1)
      out[index * size + part] = whole
        ? data[nearest(landing) * size + part]!
        : landing.weights.reduce((sum, weight, corner) => sum + weight * data[elementOf(landing.triangle, corner) * size + part]!, 0);
  });
  return { storage, size, data: out };
}

/** A face as triangles of its vertices, by cutting ears, so a concave outline is not overfilled. */
function triangles(geometry: Geometry, primitive: number, place: (vertex: number) => number[]): number[][] {
  const { offsets } = geometry.topology;
  const start = offsets[primitive]!;
  const left = Array.from({ length: offsets[primitive + 1]! - start }, (_, index) => start + index);
  if (left.length === 3) return [left];
  const normal = faceAreaVector(geometry, primitive, positionReader(geometry));
  const places = left.map(place);
  const turn = (a: number, b: number, c: number): number => {
    const [p, q, r] = [places[a - start]!, places[b - start]!, places[c - start]!];
    return dot(cross(along(q, p, -1), along(r, p, -1)), normal);
  };
  const same = (a: number, b: number): boolean => places[a - start]!.every((value, axis) => value === places[b - start]![axis]!);
  const bend = (index: number): number => Math.abs(turn(left[(index + left.length - 1) % left.length]!, left[index]!, left[(index + 1) % left.length]!));
  const result: number[][] = [];
  while (left.length > 3) {
    const { length } = left;
    const ear = left.findIndex((b, index) => {
      const [a, c] = [left[(index + length - 1) % length]!, left[(index + 1) % length]!];
      return turn(a, b, c) > 0 && left.every((other) => [a, b, c].some((own) => same(own, other)) || turn(a, b, other) < 0 || turn(b, c, other) < 0 || turn(c, a, other) < 0);
    });
    // A straight corner is no ear; when only those are left, drop the straightest.
    const at = ear >= 0 ? ear : left.reduce((best, _, index) => (bend(index) < bend(best) ? index : best), 0);
    if (ear >= 0) result.push([left[(at + length - 1) % length]!, left[at]!, left[(at + 1) % length]!]);
    left.splice(at, 1);
  }
  result.push(left);
  return result;
}
