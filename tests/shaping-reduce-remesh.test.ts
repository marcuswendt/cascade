/** Reduce and Remesh: solids stay solid, lines and attributes stay where they were. */
import { describe, expect, it } from 'vitest';
import type { Attribute, Geometry } from '../packages/contracts/src/index.js';
import {
  analyseMesh, booleanGeometry, boxGeometry, clipGeometry, reduceGeometry, setAttribute, subdivideGeometry, torusGeometry,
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
