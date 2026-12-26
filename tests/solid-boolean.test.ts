/** Boolean: volumes against hand arithmetic, refusals, and when the kernel loads. */
import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Geometry, StringAttribute } from '../packages/contracts/src/index.js';
import {
  analyseMesh, booleanGeometry, boxGeometry, clipGeometry, createStringAttribute, GeometryBuilder, mergeGeometries, polyExtrude, readString, revolveGeometry, setAttribute, setGroup, sphereGeometry, transform3DMatrix, transformGeometry3D, tubeGeometry,
  type SolidOperation,
} from '../packages/runtime/src/geometry/index.js';
import { solidKernel } from '../src/nodes/geo/manifoldKernel.js';

type V3 = [number, number, number];
const box = (size: V3, center: V3 = [0, 0, 0]): Geometry => boxGeometry({ size, center });
const cook = (operation: SolidOperation, a: Geometry, b: Geometry) => booleanGeometry(solidKernel, operation, a, b);
const merge = (...parts: Geometry[]): Geometry => mergeGeometries(parts);
function solid(points: number[], faces: number[][]): Geometry {
  const builder = new GeometryBuilder({ positionSize: 3 });
  builder.addPoints(points);
  for (const face of faces) builder.addPrimitive(face, { closed: true });
  return builder.build();
}
const flipped = (g: Geometry): Geometry => {
  const { vertexPoints, offsets } = g.topology;
  return solid(Array.from((g.point.P as { data: Float64Array }).data),
    Array.from({ length: g.primitiveCount }, (_, i) => Array.from(vertexPoints.slice(offsets[i], offsets[i + 1])).reverse()));
};
/** A prism over a counter-clockwise outline, from z = 0 to 1. */
const prism = (outline: [number, number][]): Geometry => {
  const n = outline.length;
  const ring = outline.map((_, i) => i);
  return solid([0, 1].flatMap((z) => outline.flatMap(([x, y]) => [x, y, z])),
    [[...ring].reverse(), ring.map((i) => i + n), ...ring.map((i) => [i, (i + 1) % n, ((i + 1) % n) + n, i + n])]);
};
async function volume(result: Promise<Geometry>): Promise<number> {
  const report = analyseMesh(await result);
  expect(report.problems).toEqual([]);
  return report.volume!;
}

describe('Boolean', () => {
  const a = box([2, 2, 2]);
  const b = box([2, 2, 2], [1, 1, 1]);

  it('matches the arithmetic for each operation', async () => {
    expect(await volume(cook('union', a, b))).toBeCloseTo(15, 10);
    expect(await volume(cook('intersect', a, b))).toBeCloseTo(1, 10);
    expect(await volume(cook('subtract', a, b))).toBeCloseTo(7, 10);
  });

  it('takes a clipped solid whose filled cut has a hole, and an extruded outline', async () => {
    const outline = (points: number[], size: 2 | 3) => {
      const builder = new GeometryBuilder({ positionSize: size });
      builder.addPolygon(points, { closed: true });
      return builder.build();
    };
    // Twelve divisions: the ring between radius 1 and 2 has an area of exactly 9.
    const pipe = revolveGeometry(outline([1, 0, 0, 2, 0, 0, 2, 1, 0, 1, 1, 0], 3), { divisions: 12 });
    const half = clipGeometry(pipe, { origin: [0, 0.5, 0], keep: 'below', fill: true });
    const right = box([4, 4, 4], [2, 0, 0]);
    expect(await volume(Promise.resolve(half))).toBeCloseTo(4.5, 10);
    expect(await volume(cook('intersect', half, right))).toBeCloseTo(2.25, 10);
    expect(await volume(cook('subtract', half, right))).toBeCloseTo(2.25, 10);
    expect(await volume(cook('subtract', box([6, 6, 6]), half))).toBeCloseTo(216 - 4.5, 10);
    const plate = polyExtrude(outline([-1, -1, 1, -1, 1, 1, -1, 1], 2), { distance: 3 });
    expect(await volume(cook('intersect', a, plate))).toBeCloseTo(4, 10);
  });

  it('takes overlapping shells in either input', async () => {
    const pair = merge(box([1, 1, 4], [-0.25, 0, 0]), box([1, 1, 4], [0.25, 0, 0]));
    expect(await volume(cook('subtract', a, pair))).toBeCloseTo(8 - 1.5 * 2, 10);
    expect(await volume(cook('intersect', pair, a))).toBeCloseTo(3, 10);
    expect(await volume(cook('union', pair, box([1, 1, 1], [9, 0, 0])))).toBeCloseTo(6 + 1, 10);
  });

  it('leaves the core a hollow cutter does not reach, unless another cutter fills it', async () => {
    const hollow = merge(box([2, 2, 2]), flipped(box([1, 1, 1])));
    const block = box([4, 4, 4]);
    expect(await volume(cook('subtract', block, hollow))).toBeCloseTo(64 - 7, 10);
    expect(await volume(cook('subtract', block, merge(hollow, box([0.5, 0.5, 0.5]))))).toBeCloseTo(64 - 7 - 0.125, 10);
    expect(await volume(cook('subtract', block, merge(hollow, box([1, 1, 1], [0.5, 0, 0]))))).toBeCloseTo(64 - 7 - 0.5, 10);
  });

  // Testing each point of the cavity against the whole shell took over 10 s here.
  it('cuts a finely divided hollow solid in good time, and refuses a cavity that pokes out', async () => {
    const ball = (radius: number, x = 0) => sphereGeometry({ radius: [radius, radius, radius], center: [x, 0, 0], rows: 96, columns: 192 });
    const [outer, inner] = [ball(1), ball(0.8)];
    const whole = analyseMesh(outer).volume! - analyseMesh(inner).volume!;
    expect(await volume(cook('subtract', merge(outer, flipped(inner)), box([4, 4, 2], [0, 0, 1])))).toBeCloseTo(whole / 2, 6);
    await expect(cook('subtract', merge(outer, flipped(ball(0.8, 0.5))), b)).rejects.toThrow(/Input A has a cavity that no single part holds/);
  }, 5000);

  it('triangulates concave faces', async () => {
    const arrow = prism([[0, 0], [2, 1], [4, 0], [2, 4]]);
    const comb = prism([[0, 0], [5, 0], [5, 3], [4, 3], [4, 1], [3, 1], [3, 3], [2, 3], [2, 1], [1, 1], [1, 3], [0, 3]]);
    expect(await volume(cook('intersect', arrow, box([9, 9, 9])))).toBeCloseTo(6, 10);
    expect(await volume(cook('intersect', comb, box([20, 20, 20])))).toBeCloseTo(5 + 3 * 2, 10);
    const turned = transformGeometry3D(comb, transform3DMatrix({ rotate: [20, 30, 40] }));
    expect(await volume(cook('intersect', turned, box([20, 20, 20])))).toBeCloseTo(11, 9);
  });

  it('gives an empty geometry when nothing is left', async () => {
    const none = await cook('intersect', a, box([1, 1, 1], [9, 9, 9]));
    expect([none.pointCount, none.primitiveCount]).toEqual([0, 0]);
    expect((await cook('subtract', a, box([3, 3, 3]))).primitiveCount).toBe(0);
  });

  it('refuses an open or inside-out input and says what and where', async () => {
    const tube = tubeGeometry({ caps: false });
    await expect(cook('subtract', a, tube)).rejects.toThrow(/Input B is not a closed solid.*open edge.*points \d+ and \d+.*near \(/);
    await expect(cook('union', flipped(a), b)).rejects.toThrow(/Input A is not a closed solid.*inside out.*near \(/);
  });

  it('proof 2: boxes sharing a face join into one clean box, plain and rotated', async () => {
    const pair = [box([1.1, 1, 1], [0.55, 0, 0]), box([0.7, 1, 1], [1.45, 0, 0])];
    for (const rotate of [[0, 0, 0], [20, 30, 40]] as V3[]) {
      const [left, right] = pair.map((g) => transformGeometry3D(g, transform3DMatrix({ rotate }))) as [Geometry, Geometry];
      const joined = await cook('union', left, right);
      expect([joined.primitiveCount, joined.pointCount]).toEqual([12, 8]);
      expect(await volume(Promise.resolve(joined))).toBeCloseTo(1.8, 10);
      const tag = (g: Geometry, value: number) => setAttribute(g, 'primitive', 'tag', { storage: 'i32', size: 1, data: new Int32Array(6).fill(value) });
      expect((await cook('union', tag(left, 1), tag(right, 2))).primitiveCount, 'faces that differ stay apart').toBe(20);
    }
  });

  it('proof 3: colour, names and groups survive a cut', async () => {
    const colour = Float64Array.from({ length: 8 }, (_, i) => (a.point.P as { data: Float64Array }).data[i * 3]!);
    let left = setAttribute(a, 'point', 'heat', { storage: 'f64', size: 1, data: colour });
    left = setAttribute(left, 'primitive', 'name', createStringAttribute(Array.from({ length: 6 }, (_, i) => `side${i}`)));
    left = setAttribute(left, 'vertex', 'uv', { storage: 'f64', size: 1, data: Float64Array.from(left.topology.vertexPoints, (point) => colour[point]! * 2) });
    left = setGroup(left, 'primitive', 'top', Uint8Array.of(0, 0, 0, 0, 0, 1));
    let right = setAttribute(b, 'primitive', 'name', createStringAttribute(Array.from({ length: 6 }, () => 'cutter')));
    right = setAttribute(right, 'primitive', 'N', { storage: 'f64', size: 3, data: new Float64Array(18).fill(1) });
    const cut = await cook('subtract', left, right);
    expect(await volume(Promise.resolve(cut))).toBeCloseTo(7, 10);
    const P = (cut.point.P as { data: Float64Array }).data;
    const heat = (cut.point.heat as { data: Float64Array }).data;
    const uv = (cut.vertex.uv as { data: Float64Array }).data;
    const fromA = new Set<number>();
    const names = new Set<string>();
    for (let i = 0; i < cut.primitiveCount; i += 1) {
      const name = readString(cut.primitive.name as StringAttribute, i);
      names.add(name);
      expect(cut.primitiveGroups.cut![i]).toBe(name === 'cutter' ? 1 : 0);
      expect(cut.primitiveGroups.top![i]).toBe(name === 'side5' ? 1 : 0);
      expect((cut.primitive.N as { data: Float64Array }).data[i * 3]! + 0).toBe(name === 'cutter' ? -1 : 0);
      if (name !== 'cutter') for (let v = i * 3; v < i * 3 + 3; v += 1) {
        const point = cut.topology.vertexPoints[v]!;
        fromA.add(point);
        expect(uv[v]).toBeCloseTo(P[point * 3]! * 2, 12);
      }
    }
    expect([...names].sort()).toEqual(['cutter', 'side0', 'side1', 'side2', 'side3', 'side4', 'side5']);
    for (const point of fromA) expect(heat[point]).toBeCloseTo(P[point * 3]!, 12);
  });

  it('cuts 400 holes in one batch', async () => {
    const holes = merge(...Array.from({ length: 400 }, (_, i) => transformGeometry3D(
      tubeGeometry({ radius: [1.5, 1.5], height: 20, columns: 32, axis: 'z' }),
      transform3DMatrix({ translate: [-47.5 + (i % 20) * 5, -47.5 + Math.floor(i / 20) * 5, 0] }))));
    const begin = performance.now();
    const plate = await cook('subtract', box([100, 100, 10]), holes);
    console.info(`400 holes: ${(performance.now() - begin).toFixed(0)} ms, ${plate.primitiveCount} triangles`);
    const hole = analyseMesh(holes).volume! / 400 / 2; // Each cutter is 20 tall, the plate 10.
    expect(hole).toBeCloseTo(0.5 * 32 * 1.5 ** 2 * Math.sin(Math.PI / 16) * 10, 8);
    expect(await volume(Promise.resolve(plate))).toBeCloseTo(100_000 - 400 * hole, 5);
  }, 60_000);
});

describe('proof 8: the kernel loads only for a Boolean', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-solid-')));
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.resolve(__dirname, '..');

  /** Whether a CLI cook started any WebAssembly holding Manifold: ES modules leave no trace in require's cache. */
  function loads(name: string, withBoolean: boolean): boolean {
    const nodes: unknown[] = [{ id: 'one', module: 'cascade.geo.Box' }, { id: 'two', module: 'cascade.geo.Sphere' }];
    if (withBoolean) nodes.push({ id: 'cut', module: 'cascade.geo.Boolean', props: { operation: 'subtract' } });
    const connections = withBoolean ? [[['one', 0, 'geometry'], ['cut', 0, 'a']], [['two', 0, 'geometry'], ['cut', 0, 'b']]] : [];
    fs.writeFileSync(path.join(root, `${name}.cascade`), JSON.stringify({ version: '0.2', nodes, connections }));
    const script = path.join(root, `${name}.mts`);
    fs.writeFileSync(script, `
import fs from 'node:fs';
const manifold = fs.statSync(${JSON.stringify(path.join(repo, 'node_modules/manifold-3d/manifold.wasm'))}).size;
let loaded = false;
const { instantiate } = WebAssembly;
WebAssembly.instantiate = (source, ...rest) => { loaded ||= source.byteLength === manifold; return instantiate(source, ...rest); };
const { runGraph } = await import(${JSON.stringify(path.join(repo, 'src/cli/runner.ts'))});
console.log = () => {};
await runGraph({ file: ${JSON.stringify(path.join(root, `${name}.cascade`))}, json: true });
process.stderr.write('LOADED=' + loaded + '\\n');
`);
    const { stderr } = spawnSync(path.join(repo, 'node_modules/.bin/tsx'), [script], { cwd: repo, encoding: 'utf8' });
    const answer = /LOADED=(true|false)/.exec(stderr);
    if (!answer) throw new Error(stderr.slice(-800));
    return answer[1] === 'true';
  }

  it('solids without a Boolean leave it unloaded; a Boolean loads it', () => {
    expect(loads('plain', false)).toBe(false);
    expect(loads('cut', true)).toBe(true);
  }, 60_000);
});
