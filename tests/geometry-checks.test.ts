import { describe, expect, it } from 'vitest';
import { createGeometry, type GeometryParts } from '../packages/contracts/src/geometry';

/** Two triangles over four points, with one of every storage. */
const parts = () => ({
  pointCount: 4,
  point: {
    P: { storage: 'f64' as const, size: 3, data: new Float64Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]) },
    soft: { storage: 'f32' as const, size: 1, data: new Float32Array([0, -0, 1e38, 1]) },
    id: { storage: 'i32' as const, size: 1, data: new Int32Array([0, -1, 2, 2147483647]) },
    flag: { storage: 'u8' as const, size: 1, data: new Uint8Array([0, 1, 2, 255]) },
    name: { storage: 'string' as const, size: 1, data: new Int32Array([-1, 0, 1, 1]), table: ['a', 'b'] },
  },
  topology: {
    vertexPoints: new Int32Array([0, 1, 2, 0, 2, 3]),
    offsets: new Int32Array([0, 3, 6]),
    kinds: new Uint8Array([0, 0]),
    closed: new Uint8Array([1, 1]),
  },
  pointGroups: { top: new Uint8Array([0, 0, 1, 1]) },
});
const build = (value: unknown) => createGeometry(value as GeometryParts);

describe('geometry checks', () => {
  it('accepts every storage, with -0, large values and the -1 of an unset string', () => {
    expect(build(parts()).primitiveCount).toBe(2);
    // Finite values whose sum would overflow.
    const big = parts();
    big.point.P.data.fill(Number.MAX_VALUE);
    expect(build(big).pointCount).toBe(4);
  });

  it.each([NaN, Infinity, -Infinity])('refuses %s at either end of a float array', (value) => {
    for (const at of [0, 11]) {
      const p = parts();
      p.point.P.data[at] = value;
      expect(() => build(p)).toThrow(`point.P contains ${value}`);
    }
    const soft = parts();
    soft.point.soft.data[3] = value;
    expect(() => build(soft)).toThrow(`point.soft contains ${value}`);
  });

  it('refuses opposite infinities, which would cancel in a sum', () => {
    const p = parts();
    p.point.P.data[0] = Infinity;
    p.point.P.data[1] = -Infinity;
    expect(() => build(p)).toThrow('point.P contains Infinity');
  });

  it('checks an array again after it passed, since a project node can write into it in place', () => {
    const p = parts();
    const geometry = build(p);
    p.point.P.data[5] = NaN;
    expect(() => build(p)).toThrow('point.P contains NaN');
    expect(() => build({ ...geometry, detail: {} })).toThrow('point.P contains NaN');
    p.point.P.data[5] = 0;
    p.topology.vertexPoints[5] = 4;
    expect(() => build(p)).toThrow('vertex references point 4');
    p.topology.vertexPoints[5] = 3;
    p.pointGroups.top[3] = 2;
    expect(() => build(p)).toThrow('pointGroups.top contains 2');
  });

  it('names the value that is out of range in indices and flags', () => {
    const cases: Array<[(p: ReturnType<typeof parts>) => void, string]> = [
      [(p) => { p.topology.vertexPoints[0] = -1; }, 'vertex references point -1'],
      [(p) => { p.topology.kinds[1] = 200; }, 'unknown primitive kind 200'],
      [(p) => { p.topology.closed[1] = 2; }, 'topology.closed contains 2'],
      [(p) => { p.topology.offsets[1] = 7; }, 'must not decrease'],
      [(p) => { p.point.name.data[3] = 2; }, 'point.name references table entry 2'],
      [(p) => { p.point.name.data[0] = -2; }, 'point.name references table entry -2'],
      [(p) => { p.point.name.table = ['a', 3 as never]; }, 'needs a string table'],
    ];
    for (const [spoil, message] of cases) {
      const p = parts();
      spoil(p);
      expect(() => build(p)).toThrow(message);
    }
  });
});
