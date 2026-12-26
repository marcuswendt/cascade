import type { Color, Geometry } from '@cascade/contracts';
import { describe, expect, it } from 'vitest';
import { packFaces, type FacePack } from '../packages/runtime/src/geometry/gpu/packFaces';
import { triangulate } from '../packages/runtime/src/geometry/gpu/triangulate';
import { cube, faces, grey, random, sphere, type V } from './fixtures/viewport-gpu-shapes';

type P = readonly [number, number];

const area = (ring: readonly P[]) =>
  ring.reduce((sum, [x, y], i) => sum + x * ring[(i + 1) % ring.length]![1] - ring[(i + 1) % ring.length]![0] * y, 0) / 2;

function split(ring: readonly P[]): [P, P, P][] {
  const out = new Uint32Array((ring.length - 2) * 3);
  triangulate(Float64Array.from(ring, (p) => p[0]), Float64Array.from(ring, (p) => p[1]), ring.length, out);
  expect(Math.max(...out)).toBeLessThan(ring.length);
  return Array.from({ length: ring.length - 2 }, (_, i) => [ring[out[i * 3]!]!, ring[out[i * 3 + 1]!]!, ring[out[i * 3 + 2]!]!]);
}

/** Even-odd, as the software renderer fills. */
const inside = (ring: readonly P[], [x, y]: P) => {
  let odd = false;
  ring.forEach(([ax, ay], i) => {
    const [bx, by] = ring[(i + 1) % ring.length]!;
    if (y < ay !== y < by && x < ax + ((bx - ax) * (y - ay)) / (by - ay)) odd = !odd;
  });
  return odd;
};

/** Every place inside the ring is in one triangle, and every place outside in none. */
function expectCovered(ring: readonly P[]) {
  const pieces = split(ring);
  for (const piece of pieces) expect(area(piece)).toBeGreaterThanOrEqual(-1e-12);
  expect(pieces.reduce((sum, piece) => sum + area(piece), 0)).toBeCloseTo(area(ring), 9);
  const next = random(7);
  for (let i = 0; i < 400; i += 1) {
    const place: P = [next() * 4 - 2, next() * 4 - 2];
    expect(pieces.filter((piece) => inside(piece, place)).length).toBe(inside(ring, place) ? 1 : 0);
  }
}

const star = (count: number, seed: number): P[] => {
  const next = random(seed);
  return Array.from({ length: count }, (_, i) => {
    const angle = (i / count) * Math.PI * 2;
    const reach = 0.2 + next() * 1.6;
    return [Math.cos(angle) * reach, Math.sin(angle) * reach];
  });
};

/** A square with a square hole, joined by a bridge walked both ways. */
const bridged: P[] = [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1], [-0.5, -0.5], [-0.5, 0.5], [0.5, 0.5], [0.5, -0.5], [-0.5, -0.5]];

describe('triangulate', () => {
  it('covers convex and concave rings exactly', () => {
    expectCovered([[-1, -1], [1, -1], [1, 1], [-1, 1]]);
    expectCovered([[0, 0], [-1, 1], [0, -1], [1, 1]]);
    expectCovered([[-1, -1], [1, -1], [1, 1], [0, 1], [0, 0], [-1, 0]]);
    for (let seed = 1; seed <= 30; seed += 1) expectCovered(star(5 + seed * 3, seed));
  });

  it('covers a comb, and corners in a straight line', () => {
    const comb: P[] = [[-1.5, -1], [1.5, -1]];
    for (let i = 10; i >= 0; i -= 1) comb.push([-1.5 + i * 0.3, i % 2 ? -0.8 : 1]);
    expectCovered(comb);
    expectCovered([[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [0, 0.5], [0, 0], [-1, 0]]);
  });

  it('leaves a bridged hole open', () => {
    expectCovered(bridged);
    // The same ring from every starting corner.
    for (let i = 1; i < bridged.length; i += 1) expectCovered([...bridged.slice(i), ...bridged.slice(0, i)]);
  });

  it('answers for bad rings without looping', () => {
    const next = random(3);
    const tangled = Array.from({ length: 300 }, (): P => [next(), next()]);
    for (const ring of [
      tangled,
      [[0, 0], [1, 1], [1, 0], [0, 1]] as P[],
      Array.from({ length: 9 }, (): P => [1, 1]),
      Array.from({ length: 9 }, (_, i): P => [i % 4, 0]),
      [[0, 0], [NaN, 1], [1, 1], [0, NaN], [2, 0]] as P[],
      [...bridged].reverse(),
    ]) expect(split(ring)).toHaveLength(ring.length - 2);
  });
});

const points = (pack: FacePack, triangle: number): V[] =>
  [0, 1, 2].map((i) => {
    const at = pack.triangles[triangle * 4 + i]! * 3;
    return [0, 1, 2].map((axis) => pack.positions[at + axis]! + pack.origin[axis]!) as unknown as V;
  });
const bytes = (pack: FacePack, triangle: number) =>
  [0, 8, 16, 24].map((shift) => (pack.triangles[triangle * 4 + 3]! >>> shift) & 255);

describe('packFaces', () => {
  it('packs only faces that share an edge', () => {
    const at: V[] = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [5, 0, 0], [6, 0, 0], [5, 1, 0]];
    const pack = packFaces(faces(at, [[4, 5, 6], [0, 1, 2], [0, 2, 3]]))!;
    expect(pack.triangles.length / 4).toBe(2);
    expect(points(pack, 0)).toEqual([at[0], at[1], at[2]]);
    expect(pack.normals).toBeUndefined();
    expect(packFaces(faces(at, [[4, 5, 6]]))).toBeUndefined();
    expect(packFaces(faces([], []))).toBeUndefined();
  });

  it('leaves out flat geometry with a 2-wide P', () => {
    const solid = cube();
    const flat = { ...solid, point: { P: { storage: 'f32', size: 2, data: new Float32Array(16) } } } as unknown as Geometry;
    expect(packFaces(flat)).toBeUndefined();
  });

  it('gives both halves of a face its normal, facing out', () => {
    const pack = packFaces(cube())!;
    expect(pack.triangles.length / 4).toBe(12);
    for (let i = 0; i < 12; i += 1) {
      const normal = [...pack.normals!.subarray(i * 3, i * 3 + 3)];
      expect(Math.hypot(...normal)).toBeCloseTo(1, 6);
      const [a, b, c] = points(pack, i) as [V, V, V];
      const middle = [0, 1, 2].map((axis) => (a[axis]! + b[axis]! + c[axis]!) / 3);
      expect(normal.reduce((sum, value, axis) => sum + value * middle[axis]!, 0)).toBeCloseTo(1, 6);
    }
  });

  it('keeps small detail far from the origin', () => {
    const pack = packFaces(cube([1e7, -1e7, 3e6], 0.01))!;
    expect(pack.origin).toEqual([1e7, -1e7, 3e6]);
    expect(pack.radius).toBeCloseTo(Math.sqrt(3) * 0.01, 6);
    for (const value of pack.positions) expect(Math.abs(value)).toBeCloseTo(0.01, 6);
  });

  it('packs colours in 8 bits, and in full where one is brighter than 1', () => {
    const colours = (first: number[]) => [first, ...Array.from({ length: 5 }, () => [0.2, 0.4, 0.6, 0.5])];
    const plain = packFaces(cube([0, 0, 0], 1, colours([1, -1, 0.5, 1])))!;
    expect(bytes(plain, 0)).toEqual([255, 0, 128, 255]);
    expect(bytes(plain, 2)).toEqual([51, 102, 153, 128]);
    expect(plain.colours).toBeUndefined();
    const bright = packFaces(cube([0, 0, 0], 1, colours([3, 0, 0.5, 1])))!;
    expect([...bright.colours!.subarray(0, 8)]).toEqual([3, 0, 0.5, 1, 3, 0, 0.5, 1]);
    expect(bytes(packFaces(cube(), [0, 1, 0, 1] as unknown as Color)!, 0)).toEqual([0, 255, 0, 255]);
    expect(bytes(packFaces(cube())!, 0)).toEqual(grey);
  });

  it('skips faces of no area', () => {
    const at: V[] = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [2, 0, 0]];
    const pack = packFaces(faces(at, [[0, 1, 2, 3], [1, 0, 4], [2, 1, 1]]))!;
    expect(pack.triangles.length / 4).toBe(2);
    expect(pack.origin).toEqual([0, 0, 0]);
  });

  it('keeps positions from the middle only where the shape is far from zero', () => {
    const pack = packFaces(cube([1000, 0, -30], 1))!;
    expect(pack.origin).toEqual([1000, 0, -30]);
    expect(pack.radius).toBeCloseTo(Math.sqrt(3));
  });

  it('packs a sphere closed: every edge once each way', () => {
    const pack = packFaces(sphere(24, 12))!;
    const edges = new Set<string>();
    for (let i = 0; i < pack.triangles.length; i += 4)
      for (let k = 0; k < 3; k += 1) edges.add(`${pack.triangles[i + k]}>${pack.triangles[i + ((k + 1) % 3)]}`);
    expect(edges.size).toBe((pack.triangles.length / 4) * 3);
    for (const edge of edges) expect(edges.has(edge.split('>').reverse().join('>'))).toBe(true);
  });
});
