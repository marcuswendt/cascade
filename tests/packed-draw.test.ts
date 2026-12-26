import { describe, expect, it } from 'vitest';
import { createGeometry, PRIMITIVE_KINDS, type Geometry } from '../packages/contracts/src/index';
import { boxOf, CARD, copyNote, planCopies } from '@/editor/viewport/packedDraw';
import { lineShape, packedGeometry } from './packed-fixture';

/** `faces` quads in a row, wound as polygons. */
function strip(faces: number): Geometry {
  const points = Array.from({ length: (faces + 1) * 2 }, (_, index) => [index >> 1, index & 1, index % 3]).flat();
  return createGeometry({
    pointCount: (faces + 1) * 2,
    point: { P: { storage: 'f32', size: 3, data: Float32Array.from(points) } },
    primitive: {
      Cd: { storage: 'f32', size: 4, data: Float32Array.from({ length: faces * 4 }, (_, index) => (index < 4 ? 0.5 : 1)) },
    },
    topology: {
      vertexPoints: Int32Array.from({ length: faces * 4 }, (_, index) => (index >> 2) * 2 + [0, 2, 3, 1][index & 3]!),
      offsets: Int32Array.from({ length: faces + 1 }, (_, index) => index * 4),
      kinds: new Uint8Array(faces).fill(PRIMITIVE_KINDS.indexOf('poly')),
      closed: new Uint8Array(faces).fill(1),
    },
  });
}

/** Bare points at the given places, three wide unless `size` says otherwise. */
function cloud(places: number[], size: 2 | 3 = 3): Geometry {
  const pointCount = places.length / size;
  return createGeometry({
    pointCount,
    point: { P: { storage: 'f32', size, data: Float32Array.from(places) } },
    topology: { vertexPoints: new Int32Array(0), offsets: Int32Array.of(0), kinds: new Uint8Array(0), closed: new Uint8Array(0) },
  });
}

const copies = (shape: Geometry, count: number, line = false) =>
  packedGeometry({ shapes: [shape], shape: new Array<number>(count).fill(0), line });

describe('the box standing in for a shape', () => {
  it('is six faces round a solid shape, in its first face colour', () => {
    const box = boxOf(strip(5));
    expect([box.pointCount, box.primitiveCount]).toEqual([8, 6]);
    expect(Array.from(box.point.P!.data.slice(0, 3))).toEqual([0, 0, 0]);
    expect(Array.from(box.point.P!.data.slice(21))).toEqual([5, 1, 2]);
    expect(Array.from(box.primitive.Cd!.data.slice(20))).toEqual([0.5, 0.5, 0.5, 0.5]);
  });

  it('is a rectangle for a flat shape, two wide or three', () => {
    for (const size of [2, 3] as const) {
      const places = size === 2 ? [0, 0, 2, 0, 0, 3] : [0, 0, 7, 2, 0, 7, 0, 3, 7];
      const box = boxOf(cloud(places, size));
      expect([box.pointCount, box.primitiveCount, box.point.P!.size]).toEqual([4, 1, size]);
      expect(box.topology.closed[0]).toBe(1);
    }
  });

  it('is an open line, a single point or nothing for a thinner shape', () => {
    const line = boxOf(cloud([0, 0, 0, 0, 4, 0]));
    expect([line.pointCount, line.primitiveCount, line.topology.closed[0]]).toEqual([2, 1, 0]);
    const dot = boxOf(cloud([1, 2, 3, 1, 2, 3]));
    expect([dot.pointCount, dot.primitiveCount]).toEqual([1, 0]);
    const empty = boxOf(cloud([]));
    expect([empty.pointCount, empty.primitiveCount]).toEqual([0, 0]);
  });
});

describe('choosing how copies are drawn', () => {
  const limits = (faces: number) => ({ faces, boxes: 100_000 });
  const sphere = strip(100);

  it('draws them whole up to the budget, ordinary geometry counted', () => {
    expect(planCopies([copies(sphere, 10)], limits(1000)).mode).toBe('whole');
    const beside = planCopies([copies(sphere, 10, true)], limits(1000));
    expect([beside.mode, beside.faces]).toEqual(['boxes', 1001]);
  });

  it('swaps only the shapes for boxes over it, and says why', () => {
    const geometry = copies(sphere, 11);
    const plan = planCopies([geometry], limits(1000));
    expect([plan.mode, plan.faces, plan.boxFaces]).toEqual(['boxes', 1100, 66]);
    expect(plan.geometries[0]!.packed!.shapes[0]).toBe(boxOf(sphere));
    expect(plan.geometries[0]!.packed!.transforms).toBe(geometry.packed!.transforms);
    expect(plan.geometries[0]!.point).toBe(geometry.point);
    expect(planCopies([geometry], limits(1000)).geometries[0]).toBe(plan.geometries[0]);
    expect(copyNote(plan)).toBe(', shown as boxes: 1,100 faces is too many to draw here');
  });

  it('falls to dots when the boxes are too many as well', () => {
    const plan = planCopies([copies(sphere, 200)], limits(1000));
    expect(plan.mode).toBe('dots');
    expect(copyNote(plan)).toBe(', shown as dots: even as boxes, 1,200 faces is too many to draw here');
  });

  it('shows dots past 100,000 copies, however cheap their boxes', () => {
    expect(planCopies([copies(sphere, 100_000)], limits(700_000)).mode).toBe('boxes');
    expect(planCopies([copies(sphere, 100_001)], limits(700_000)).mode).toBe('dots');
  });

  it('says millions in words, and points for copies of bare points', () => {
    expect(copyNote(planCopies([copies(sphere, 504)], limits(40_000)))).toContain('50,400 faces');
    expect(copyNote(planCopies([copies(strip(5040), 10_000)]))).toContain('50 million faces');
    const points = planCopies([copies(cloud(Array.from({ length: 300 }, (_, i) => i)), 20)], limits(1000));
    expect([points.mode, points.unit, points.faces]).toEqual(['boxes', 'points', 2000]);
  });

  it('leaves geometry without copies whole, however large', () => {
    const plain = strip(20);
    const plan = planCopies([plain], limits(10));
    expect([plan.mode, plan.geometries[0]]).toEqual(['whole', plain]);
    expect(copyNote(plan)).toBe('');
    expect(planCopies([copies(lineShape(), 3)]).mode).toBe('whole');
  });

  it('gives the graphics card far more, and still a limit on faces and on copies', () => {
    expect(planCopies([copies(sphere, 1_000_000)], CARD).mode).toBe('whole');
    expect(planCopies([copies(sphere, 1_000_001)], CARD).mode).toBe('dots');
    const heavy = planCopies([copies(strip(6000), 100_000)], CARD);
    expect(copyNote(heavy)).toContain('shown as boxes: 600 million faces');
    expect(copyNote(planCopies([copies(strip(5000), 300_000)], CARD))).toContain('1.5 billion faces');
    expect(planCopies([copies(sphere, 10, true)], CARD).ordinary).toBe(1);
  });
});
