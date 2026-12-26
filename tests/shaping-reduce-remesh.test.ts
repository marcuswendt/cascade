/** Reduce and Remesh: solids stay solid, lines and attributes stay where they were. */
import { describe, expect, it } from 'vitest';
import type { Attribute, Geometry } from '../packages/contracts/src/index.js';
import {
  analyseMesh, booleanGeometry, boxGeometry, clipGeometry, reduceGeometry, remeshGeometry, setAttribute, subdivideGeometry, torusGeometry,
} from '../packages/runtime/src/geometry/index.js';
import { solidKernel } from '../src/nodes/geo/manifoldKernel.js';

const numbers = (geometry: Geometry, level: 'point' | 'vertex', name: string): number[] => Array.from((geometry[level][name] as Attribute).data);
/** The volume of a result that must be closed and wound outwards. */
function volume(geometry: Geometry): number {
  const report = analyseMesh(geometry);
  expect(report.problems).toEqual([]);
  expect(report.solid).toBe(true);
  return report.volume!;
}
/** A round ball bitten out of a box: flat faces, a curved one and a sharp rim. */
const bitten = (): Promise<Geometry> => {
  const ball = subdivideGeometry(boxGeometry({ size: [2, 2, 2], center: [1, 1, 1] }), { depth: 4 });
  return booleanGeometry(solidKernel, 'subtract', boxGeometry({ size: [2, 2, 2] }), ball);
};
const fine = (depth: number): Geometry => subdivideGeometry(boxGeometry({ size: [2, 2, 2] }), { depth, algorithm: 'bilinear' });
/** Point `x` and vertex `u` that follow the position, with a jump in `u` at x = 0. */
function painted(geometry: Geometry): Geometry {
  const at = numbers(geometry, 'point', 'P');
  const { vertexPoints, offsets } = geometry.topology;
  const u = new Float64Array(geometry.vertexCount);
  for (let face = 0; face < geometry.primitiveCount; face += 1) {
    const own = Array.from(vertexPoints.slice(offsets[face], offsets[face + 1]));
    const right = own.reduce((sum, point) => sum + at[point * 3]!, 0) > 0;
    own.forEach((point, corner) => { u[offsets[face]! + corner] = at[point * 3]! + (right ? 10 : 0); });
  }
  const one = setAttribute(geometry, 'point', 'x', { storage: 'f64', size: 1, data: Float64Array.from({ length: geometry.pointCount }, (_, point) => at[point * 3]!) });
  return setAttribute(one, 'vertex', 'u', { storage: 'f64', size: 1, data: u });
}
function expectPainted(geometry: Geometry): void {
  const at = numbers(geometry, 'point', 'P');
  numbers(geometry, 'point', 'x').forEach((value, point) => expect(value).toBeCloseTo(at[point * 3]!, 6));
  const u = numbers(geometry, 'vertex', 'u');
  for (let corner = 0; corner < u.length; corner += 3) {
    const xs = [0, 1, 2].map((index) => at[geometry.topology.vertexPoints[corner + index]! * 3]!);
    const right = xs[0]! + xs[1]! + xs[2]! > 0;
    expect(xs.every((x) => (right ? x > -1e-9 : x < 1e-9))).toBe(true);
    xs.forEach((x, index) => expect(u[corner + index]).toBeCloseTo(x + (right ? 10 : 0), 6));
  }
}
const openHalf = (): Geometry => clipGeometry(fine(3), { direction: [0, 1, 0], keep: 'below' });

describe('Reduce', () => {
  it('takes a finely divided box back to twelve triangles', () => {
    const result = reduceGeometry(fine(3), { count: 12 });
    expect(result.primitiveCount).toBe(12);
    expect(volume(result)).toBeCloseTo(8, 9);
  });

  it('keeps a Boolean result closed and facing outwards, however few are left', async () => {
    const source = await bitten();
    const before = volume(source);
    for (const [percent, off] of [[50, 0.01], [20, 0.02], [0, 1]] as const) {
      const result = reduceGeometry(source, { percent });
      expect(Math.abs(volume(result) - before)).toBeLessThan(off * before);
      if (percent > 0) expect(result.primitiveCount).toBeLessThanOrEqual(Math.round((source.primitiveCount * percent) / 100));
    }
  });

  it('keeps the hole of a torus', () => {
    const result = reduceGeometry(torusGeometry(), { percent: 0 });
    volume(result);
    expect(result.pointCount - result.primitiveCount / 2).toBe(0);
  });

  it('keeps attributes in place and a seam sharp', () => {
    const result = reduceGeometry(painted(fine(3)), { percent: 10 });
    expect(volume(result)).toBeCloseTo(8, 9);
    expectPainted(result);
  });

  it('keeps the shape of an open edge, or all its points', () => {
    const open = openHalf();
    const edges = analyseMesh(open).openEdges;
    const result = analyseMesh(reduceGeometry(open, { percent: 5 }));
    expect(result.openEdges).toBeLessThan(edges);
    expect(result.area).toBeCloseTo(12, 6);
    expect(analyseMesh(reduceGeometry(open, { percent: 5, holdBoundary: true })).openEdges).toBe(edges);
  });

  it('leaves faces outside the group alone', () => {
    const source = fine(3);
    const group = Uint8Array.from({ length: source.primitiveCount }, (_, face) => (face < source.primitiveCount / 2 ? 1 : 0));
    const result = reduceGeometry(source, { group, percent: 40 });
    expect(volume(result)).toBeCloseTo(8, 9);
    expect(result.primitiveCount).toBeGreaterThan(source.primitiveCount / 2);
  });

  it('refuses a target that is not one', () => {
    expect(() => reduceGeometry(fine(1), { percent: 101 })).toThrow(/Percent/);
    expect(() => reduceGeometry(fine(1), { count: -1 })).toThrow(/Triangles/);
  });
});

describe('Remesh', () => {
  const lengths = (geometry: Geometry): number[] => {
    const at = numbers(geometry, 'point', 'P');
    const { vertexPoints } = geometry.topology;
    return Array.from(vertexPoints, (point, corner) => {
      const next = vertexPoints[corner % 3 === 2 ? corner - 2 : corner + 1]!;
      return Math.hypot(...[0, 1, 2].map((axis) => at[point * 3 + axis]! - at[next * 3 + axis]!));
    });
  };

  it('gives a box even triangles and keeps its edges', () => {
    const result = remeshGeometry(boxGeometry({ size: [2, 2, 2] }), { length: 0.25 });
    expect(volume(result)).toBeCloseTo(8, 9);
    const all = lengths(result);
    const good = all.filter((length) => length > 0.25 * 0.6 && length < 0.25 * 1.5).length;
    expect(good / all.length).toBeGreaterThan(0.97);
    expect(all.reduce((sum, length) => sum + length, 0) / all.length).toBeCloseTo(0.25, 1);
  });

  it('keeps a Boolean result closed and facing outwards, finer or coarser', async () => {
    const source = await bitten();
    const before = volume(source);
    for (const [length, off] of [[0.1, 0.003], [0.2, 0.01], [0.6, 0.06]] as const)
      expect(Math.abs(volume(remeshGeometry(source, { length })) - before), `length ${length}`).toBeLessThan(off * before);
  });

  it('keeps the hole of a torus, attributes in place and a seam sharp', () => {
    const ring = remeshGeometry(torusGeometry(), { length: 0.1 });
    volume(ring);
    expect(ring.pointCount - ring.primitiveCount / 2).toBe(0);
    const result = remeshGeometry(painted(fine(2)), { length: 0.3 });
    expect(volume(result)).toBeCloseTo(8, 9);
    expectPainted(result);
  });

  it('keeps an open edge, and the edges shared with faces outside the group', () => {
    expect(analyseMesh(remeshGeometry(openHalf(), { length: 0.3 })).area).toBeCloseTo(12, 6);
    const group = Uint8Array.of(1, 1, 1, 0, 0, 0);
    const result = remeshGeometry(boxGeometry({ size: [2, 2, 2] }), { group, length: 0.5 });
    expect(volume(result)).toBeCloseTo(8, 9);
  });

  it('refuses a length of zero, or one far too short', () => {
    expect(() => remeshGeometry(fine(1), { length: 0 })).toThrow(/above zero/);
    expect(() => remeshGeometry(fine(1), { length: 1e-5 })).toThrow(/million/);
  });
});
