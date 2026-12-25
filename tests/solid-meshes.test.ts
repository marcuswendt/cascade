/**
 * The solid generators, the 3D transform, Normal and the mesh analysis. Edges and
 * volumes are counted here from the raw arrays, not through `analyseMesh`, so
 * the generators and the checker are each held to something other than the other.
 */
import { describe, expect, it } from 'vitest';
import type { Attribute, Geometry } from '../packages/contracts/src/index.js';
import {
  analyseMesh, boxGeometry, computeNormals, GeometryBuilder, gridGeometry, mergeGeometries, rectangleGeometry, requireSolid,
  ROTATE_ORDERS, setAttribute, sphereGeometry, torusGeometry, transform3DMatrix, transformGeometry3D, tubeGeometry,
} from '../packages/runtime/src/geometry/index.js';

type V3 = [number, number, number];
const P = (g: Geometry, i: number): V3 => Array.from((g.point.P as Attribute).data.slice(i * 3, i * 3 + 3)) as V3;
const faces = (g: Geometry): number[][] => Array.from({ length: g.primitiveCount }, (_, i) =>
  Array.from(g.topology.vertexPoints.slice(g.topology.offsets[i], g.topology.offsets[i + 1])));
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const minus = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

function volume(g: Geometry): number {
  let sum = 0;
  for (const face of faces(g))
    for (let i = 1; i + 1 < face.length; i += 1) sum += dot(P(g, face[0]!), cross(P(g, face[i]!), P(g, face[i + 1]!))) / 6;
  return sum;
}

/** Edges not used exactly once in each direction. */
function badEdges(g: Geometry): number {
  const uses = new Map<string, number>();
  for (const face of faces(g)) face.forEach((a, i) => {
    const key = `${a}>${face[(i + 1) % face.length]}`;
    uses.set(key, (uses.get(key) ?? 0) + 1);
  });
  return [...uses].filter(([key, n]) => n !== 1 || uses.get(key.split('>').reverse().join('>')) !== 1).length;
}

/** Volume of a profile of `[radius, height]` stations turned in `n` flat steps. */
function turned(profile: [number, number][], n: number, loop = false): number {
  const stations = loop ? [...profile, profile[0]!] : profile;
  let sum = 0;
  for (let i = 1; i < stations.length; i += 1) {
    const [a, y0] = stations[i - 1]!;
    const [b, y1] = stations[i]!;
    sum += (n / 2) * Math.sin((2 * Math.PI) / n) * ((a * a + a * b + b * b) / 3) * (y1 - y0);
  }
  return sum;
}
const sphereProfile = (rows: number): [number, number][] => Array.from({ length: rows }, (_, i) => {
  const angle = Math.PI * (i / (rows - 1) - 0.5);
  return [i === 0 || i === rows - 1 ? 0 : Math.cos(angle), Math.sin(angle)];
});
const ringProfile = (ring: number, section: number, n: number): [number, number][] => Array.from({ length: n }, (_, i) =>
  [ring + section * Math.cos((2 * Math.PI * i) / n), section * Math.sin((2 * Math.PI * i) / n)]);

const center = [3, -2, 5] as const;
const solids: [string, Geometry, number][] = [
  ['box', boxGeometry(), 1],
  ['box, divided', boxGeometry({ size: [2, 3, 4], center, divisions: [1, 2, 3] }), 24],
  ['sphere', sphereGeometry(), turned(sphereProfile(13), 24)],
  ['sphere, lowest', sphereGeometry({ rows: 3, columns: 3 }), turned(sphereProfile(3), 3)],
  ['ellipsoid', sphereGeometry({ radius: [1, 2, 3], center, axis: 'z', rows: 6, columns: 7 }), 6 * turned(sphereProfile(6), 7)],
  ['tube', tubeGeometry(), turned([[1, -0.5], [1, 0.5]], 12)],
  ['tube, lowest', tubeGeometry({ rows: 2, columns: 3, center }), turned([[1, -0.5], [1, 0.5]], 3)],
  ['tube, tapered', tubeGeometry({ radius: [1, 2], height: 3, rows: 4, columns: 5, axis: 'x' }), turned([[2, -1.5], [1, 1.5]], 5)],
  ['cone, top zero', tubeGeometry({ radius: [0, 2], height: 3, columns: 8 }), turned([[2, -1.5], [0, 1.5]], 8)],
  ['cone, bottom zero', tubeGeometry({ radius: [2, 0], height: 3, rows: 3, columns: 3, axis: 'z' }), turned([[0, -1.5], [2, 1.5]], 3)],
  ['torus', torusGeometry(), turned(ringProfile(1, 0.5, 12), 24, true)],
  ['torus, lowest', torusGeometry({ radius: [2, 1], center, axis: 'x', rows: 3, columns: 3 }), turned(ringProfile(2, 1, 3), 3, true)],
];

describe('solid generators', () => {
  it.each(solids)('%s is closed, wound outwards and has the exact faceted volume', (_name, g, exact) => {
    expect((g.point.P as Attribute).size).toBe(3);
    expect([...g.topology.closed].every((c) => c === 1) && [...g.topology.kinds].every((k) => k === 0)).toBe(true);
    expect(badEdges(g)).toBe(0);
    // Shared points: a closed genus-0 or genus-1 surface has Euler number 2 or 0.
    expect(g.pointCount - g.vertexCount / 2 + g.primitiveCount).toBe(_name.startsWith('torus') ? 0 : 2);
    expect(volume(g)).toBeGreaterThan(0);
    expect(Math.abs(volume(g) / exact - 1)).toBeLessThan(1e-12);
    const report = analyseMesh(g);
    expect(report).toMatchObject({ solid: true, closed: true, manifold: true, winding: 'outward', problems: [] });
    expect(report.parts).toHaveLength(1);
    expect(Math.abs(report.volume! / exact - 1)).toBeLessThan(1e-12);
  });

  it('leaves both tube ends open without caps, and only the wide end of a cone', () => {
    expect(analyseMesh(tubeGeometry({ caps: false }))).toMatchObject({ solid: false, openEdges: 24, volume: null, winding: 'unknown' });
    expect(analyseMesh(tubeGeometry({ caps: false, radius: [0, 1], columns: 3 })).openEdges).toBe(3);
    expect(analyseMesh(tubeGeometry({ caps: false, radius: [1, 0], columns: 3 })).openEdges).toBe(3);
  });

  it('faces a grid along its plane', () => {
    for (const [plane, normal] of [['xy', [0, 0, 1]], ['yz', [1, 0, 0]], ['zx', [0, 1, 0]]] as const) {
      const g = gridGeometry({ plane, rows: 2, columns: 3, size: [4, 6] });
      expect([g.pointCount, g.primitiveCount]).toEqual([6, 2]);
      const n = computeNormals(g, { level: 'primitive' }).primitive.N as Attribute;
      normal.forEach((value, axis) => expect(n.data[axis]).toBeCloseTo(value, 12));
      expect(analyseMesh(g).area).toBeCloseTo(24, 12);
    }
  });

  it('refuses sizes and divisions that make no solid', () => {
    expect(() => boxGeometry({ size: [1, 0, 1] })).toThrow(/greater than zero/);
    expect(() => sphereGeometry({ rows: 2 })).toThrow(/at least 3/);
    expect(() => tubeGeometry({ radius: [0, 0] })).toThrow(/only one end/);
    expect(() => tubeGeometry({ columns: 2.5 })).toThrow(/whole number/);
    expect(() => torusGeometry({ radius: [1, 1] })).toThrow(/passes through itself/);
  });
});

describe('3D transform', () => {
  const point = (g: Geometry, p: V3): Geometry => {
    const builder = new GeometryBuilder({ positionSize: 3 });
    builder.addPoints(p);
    return transformGeometry3D(builder.build(), transform3DMatrix(g as never));
  };
  const apply = (parameters: object, p: V3): V3 => P(point(parameters as never, p), 0);

  it('scales, then rotates, about the pivot, then translates', () => {
    expect(apply({ scale: [2, 1, 1], rotate: [0, 0, 90], translate: [10, 0, 0] }, [1, 0, 0])).toEqual([10, 2, 0]);
    expect(apply({ scale: [2, 2, 2], rotate: [0, 0, 90], pivot: [1, 0, 0] }, [2, 0, 0])).toEqual([1, 2, 0]);
    expect(apply({ scale: [1, 2, 1], uniformScale: 3 }, [1, 1, 1])).toEqual([3, 6, 3]);
  });

  it('applies the rotate order first letter first, right-handed', () => {
    expect(apply({ rotate: [90, 0, 0] }, [0, 1, 0])).toEqual([0, 0, 1]);
    expect(apply({ rotate: [0, 90, 0] }, [0, 0, 1])).toEqual([1, 0, 0]);
    for (const order of ROTATE_ORDERS) {
      const angles: V3 = [20, 35, 50];
      let stepped: V3 = [1, 2, 3];
      for (const letter of order) {
        const rotate: V3 = [0, 0, 0];
        rotate['xyz'.indexOf(letter)] = angles['xyz'.indexOf(letter)]!;
        stepped = apply({ rotate }, stepped);
      }
      apply({ rotate: angles, rotateOrder: order }, [1, 2, 3]).forEach((value, axis) => expect(value).toBeCloseTo(stepped[axis]!, 12));
    }
  });

  it('keeps a solid outward under every sign of scale', () => {
    for (const scale of [[-1, 2, 3], [-1, -2, 3], [-1, -2, -3]] as V3[]) {
      const g = transformGeometry3D(torusGeometry(), transform3DMatrix({ scale, rotate: [10, 20, 30] }));
      expect(badEdges(g)).toBe(0);
      expect(volume(g) / (6 * volume(torusGeometry()))).toBeCloseTo(1, 12);
      expect(analyseMesh(g).solid).toBe(true);
    }
  });

  it.each(['point', 'vertex', 'primitive'] as const)('carries %s normals through non-uniform and mirroring scales', (level) => {
    // Flat faces: the transformed normal must match the transformed face.
    const source = computeNormals(sphereGeometry({ rows: 5, columns: 6 }), { level, cuspAngle: 0 });
    for (const scale of [[1, 4, 0.5], [-1, 4, 0.5]] as V3[]) {
      const matrix = transform3DMatrix({ scale, rotate: [15, 25, 35] });
      const moved = transformGeometry3D(source, matrix);
      const N = moved[level].N as Attribute;
      for (let i = 0; i < N.data.length / 3; i += 1) expect(Math.hypot(...N.data.slice(i * 3, i * 3 + 3))).toBeCloseTo(1, 12);
      faces(moved).forEach((face, f) => face.forEach((p, k) => {
        const n = Array.from(N.data.slice(...(level === 'primitive' ? [f * 3, f * 3 + 3] : level === 'vertex'
          ? [(moved.topology.offsets[f]! + k) * 3, (moved.topology.offsets[f]! + k) * 3 + 3] : [p * 3, p * 3 + 3]))) as V3;
        const area = cross(minus(P(moved, face[1]!), P(moved, face[0]!)), minus(P(moved, face[2]!), P(moved, face[0]!)));
        const cosine = dot(n, area) / Math.hypot(...area);
        if (level === 'point') expect(cosine).toBeGreaterThan(0);
        else expect(cosine).toBeCloseTo(1, 10);
      }));
    }
  });

  describe('orient, up and v', () => {
    type Q = [number, number, number, number];
    const turnBy = ([x, y, z, w]: Q, p: V3): V3 => {
      const t = cross([x, y, z], p).map((c) => 2 * c) as V3;
      const u = cross([x, y, z], t);
      return p.map((c, i) => c + w * t[i]! + u[i]!) as V3;
    };
    const unit = <T extends number[]>(a: T): T => a.map((c) => c / Math.hypot(...a)) as T;
    const near = (a: number[], b: number[], digits = 12): void => a.forEach((c, i) => expect(c).toBeCloseTo(b[i]!, digits));
    const q = unit([0.3, -0.5, 0.2, 0.7] as Q);
    const X: V3 = [1, 0, 0], Y: V3 = [0, 1, 0], Z: V3 = [0, 0, 1];
    const f64 = (...data: number[]): Attribute => ({ storage: 'f64', size: data.length as 3, data: Float64Array.from(data) });
    const carry = (parameters: object, attributes: Record<string, Attribute>): ((name: string) => number[]) => {
      const builder = new GeometryBuilder({ positionSize: 3 });
      builder.addPoints([7, 8, 9]);
      let g = builder.build();
      for (const [name, attribute] of Object.entries(attributes)) g = setAttribute(g, 'point', name, attribute);
      const moved = transformGeometry3D(g, transform3DMatrix(parameters as never));
      return (name) => [...(moved.point[name] as Attribute).data];
    };

    it('turns all three under a rotation and never translates them', () => {
      const rotate = { rotate: [20, 35, 50] };
      const got = carry({ ...rotate, translate: [5, 6, 7] }, { orient: f64(...q), up: f64(0, 2, 0), v: f64(1, 2, 3) });
      near(got('v'), apply(rotate, [1, 2, 3]));
      near(got('up'), apply(rotate, [0, 2, 0]));
      for (const axis of [X, Y, Z]) near(turnBy(got('orient') as Q, axis), apply(rotate, turnBy(q, axis)));
    });

    it('scales v and up, and leaves uneven scale out of orient', () => {
      const scaled = { scale: [1, 4, 0.5], rotate: [20, 35, 50] };
      const got = carry(scaled, { orient: f64(...q), up: f64(0, 2, 0), v: f64(1, 2, 3) });
      near(got('v'), apply(scaled, [1, 2, 3]));
      near(got('up'), apply(scaled, [0, 2, 0]));
      expect(Math.hypot(...got('orient'))).toBeCloseTo(1, 12);
      near(got('orient'), carry({ rotate: [20, 35, 50] }, { orient: f64(...q) })('orient'));
    });

    it.each([[[-1, 1, 1]], [[1, -1, 1]], [[1, 1, -1]], [[-1, -1, -1]], [[-1, -1, 1]]] as [V3][])('mirrors by %j', (scale) => {
      const mirror = { scale, rotate: [20, 35, 50] };
      const got = carry(mirror, { orient: f64(...q), v: f64(1, 2, 3), up: f64(...turnBy(q, Y)), N: f64(...turnBy(q, Z)) });
      const orient = got('orient') as Q;
      near(got('v'), apply(mirror, [1, 2, 3]));
      expect(Math.hypot(...orient)).toBeCloseTo(1, 12);
      near(turnBy(orient, Y), got('up'));
      near(turnBy(orient, Z), got('N'));
      if (scale[0] * scale[1] * scale[2] > 0) near(turnBy(orient, X), apply(mirror, turnBy(q, X)));
    });

    it('rebuilds a flattened axis, widens 2-wide vectors and leaves other shapes alone', () => {
      const turned = carry({ rotate: [20, 35, 50] }, { orient: f64(...q) })('orient');
      for (const scale of [[0, 1, 1], [1, 0, 1], [1, 1, 0]]) near(carry({ scale, rotate: [20, 35, 50] }, { orient: f64(...q) })('orient'), turned);
      for (const scale of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, 0]]) expect(Math.hypot(...carry({ scale }, { orient: f64(...q) })('orient'))).toBeCloseTo(1, 12);
      const got = carry({ rotate: [90, 0, 0] }, { v: f64(1, 2), orient: f64(1, 2, 3), rest: f64(1, 2, 3) });
      expect(got('v')).toEqual([1, 0, 2]);
      expect(got('orient')).toEqual([1, 2, 3]);
      expect(got('rest')).toEqual([1, 2, 3]);
    });
  });

  it('keeps vertex attributes on their corners when it rewinds, and lifts 2D geometry', () => {
    const box = boxGeometry();
    const tagged = setAttribute(box, 'vertex', 'corner', { storage: 'i32', size: 1, data: Int32Array.from(box.topology.vertexPoints) });
    const moved = transformGeometry3D(tagged, transform3DMatrix({ scale: [-1, 1, 1] }));
    expect([...(moved.vertex.corner as Attribute).data]).toEqual([...moved.topology.vertexPoints]);
    const stood = transformGeometry3D(rectangleGeometry(), transform3DMatrix({ rotate: [90, 0, 0] }));
    expect(P(stood, 2)).toEqual([0.5, 0, 0.5]);
  });
});

describe('Normal', () => {
  it('keeps a box hard at 60 degrees, smooths it at 90, and clears other levels', () => {
    const hard = computeNormals(computeNormals(boxGeometry(), { level: 'point' }));
    expect(hard.point.N).toBeUndefined();
    const n = hard.vertex.N as Attribute;
    for (let v = 0; v < hard.vertexCount; v += 1) expect(Math.max(...n.data.slice(v * 3, v * 3 + 3).map(Math.abs))).toBeCloseTo(1, 12);
    const smooth = computeNormals(boxGeometry(), { cuspAngle: 90, reverse: true });
    const p = P(smooth, smooth.topology.vertexPoints[0]!);
    p.forEach((value, axis) => expect((smooth.vertex.N as Attribute).data[axis]).toBeCloseTo(-Math.sign(value) / Math.sqrt(3), 12));
  });
});

describe('mesh analysis', () => {
  const rebuild = (g: Geometry, edit: (list: number[][]) => number[][]): Geometry => {
    const builder = new GeometryBuilder({ positionSize: 3 });
    builder.addPoints((g.point.P as Attribute).data);
    for (const face of edit(faces(g))) builder.addPrimitive(face, { closed: true });
    return builder.build();
  };
  const kinds = (g: Geometry): string[] => analyseMesh(g).problems.map((p) => p.kind);

  it('says where a face is missing, and refuses it', () => {
    const open = rebuild(boxGeometry(), (list) => list.slice(1));
    const { problems, openEdges } = analyseMesh(open);
    expect(openEdges).toBe(4);
    expect(problems[0]!.places[0]!.points).toHaveLength(2);
    expect(problems[0]!.places[0]!.position[0]).toBe(-0.5);
    expect(() => requireSolid(open, 'Input A')).toThrow(/Input A is not a closed solid\. 4 open edges.*points \d+ and \d+.*near \(-0\.5/);
  });

  it('tells flipped, inside-out, non-manifold, flat and unshared apart', () => {
    expect(kinds(rebuild(boxGeometry(), ([first, ...rest]) => [[...first!].reverse(), ...rest]))).toEqual(['flipped-face']);
    const inward = rebuild(boxGeometry(), (list) => list.map((face) => [...face].reverse()));
    expect(analyseMesh(inward)).toMatchObject({ winding: 'inward', volume: -1, closed: true, solid: false });
    expect(kinds(rebuild(boxGeometry(), (list) => [...list, list[0]!]))).toContain('non-manifold-edge');
    expect(kinds(transformGeometry3D(boxGeometry(), transform3DMatrix({ scale: [1, 0, 1] })))).toEqual(['flat']);
    const loose = new GeometryBuilder({ positionSize: 3 });
    for (const face of faces(boxGeometry())) loose.addPolygon(face.flatMap((i) => P(boxGeometry(), i)), { closed: true });
    expect(analyseMesh(loose.build()).problems[0]!.message).toMatch(/24 of them lie exactly on another open edge/);
    expect(kinds(rectangleGeometry())).toEqual(['open-edge']);
    expect(kinds(new GeometryBuilder({ positionSize: 3 }).build())).toEqual(['no-faces']);
  });

  it('counts parts and tells a cavity from an inside-out part', () => {
    const inner = rebuild(boxGeometry(), (list) => list.map((face) => [...face].reverse()));
    const outer = boxGeometry({ size: [3, 3, 3] });
    const hollow = analyseMesh(mergeGeometries([outer, inner]));
    expect(hollow).toMatchObject({ solid: true, winding: 'outward' });
    expect(hollow.volume).toBeCloseTo(26, 12);
    expect(hollow.parts.map((part) => part.cavity)).toEqual([false, true]);
    const apart = mergeGeometries([outer, transformGeometry3D(inner, transform3DMatrix({ translate: [9, 0, 0] }))]);
    expect(analyseMesh(apart)).toMatchObject({ solid: false, winding: 'mixed' });
    expect(analyseMesh(apart).bounds).toEqual({ min: [-1.5, -1.5, -1.5], max: [9.5, 1.5, 1.5] });
  });
});
