/** Copy to Points in 3D: Houdini's instancing attributes in its order, and the plate graph. */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { openProjectGraph } from '@/cli/projectRuntime';
import type { Attribute, Geometry } from '../packages/contracts/src/index.js';
import {
  analyseMesh, boxGeometry, copyToPoints, GeometryBuilder, rectangleGeometry,
} from '../packages/runtime/src/geometry/index.js';

type V3 = [number, number, number];
const h = Math.SQRT1_2;
const ABOUT_X = [h, 0, 0, h];
const ABOUT_Z = [0, 0, h, h];
const P: V3 = [5, 6, 7];

/** One triangle whose corners are the ends of the x, y and z axes. */
const axes = (() => {
  const builder = new GeometryBuilder({ positionSize: 3 });
  builder.addPoints([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  builder.addPrimitive([0, 1, 2], { closed: true });
  return builder.build();
})();
function target(attributes: Record<string, number[]>, at: number[] = P): Geometry {
  const builder = new GeometryBuilder({ positionSize: at.length as 2 | 3 });
  builder.addPoints(at);
  for (const [name, value] of Object.entries(attributes)) builder.setNumericAttribute('point', name, value, value.length);
  return builder.build();
}
const numbers = (geometry: Geometry, name = 'P'): number[] => Array.from((geometry.point[name] as Attribute).data);
/** Where the ends of the axes land, measured from `from`. */
function expectAxes(attributes: Record<string, number[]>, expected: V3[], from: V3 = P): void {
  const found = numbers(copyToPoints(axes, target(attributes)));
  expected.flat().forEach((value, index) => expect(found[index]! - from[index % 3]!, `value ${index}`).toBeCloseTo(value, 12));
}

describe('a 3D copy is placed by', () => {
  it('P alone, z included, when nothing else is set or the option is off', () => {
    expectAxes({}, [[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
    const off = copyToPoints(axes, target({ N: [1, 0, 0], pscale: [3], trans: [1, 1, 1] }), { useTargetOrientations: false });
    expect(numbers(off)).toEqual([6, 6, 7, 5, 7, 7, 5, 6, 8]);
    expect(numbers(copyToPoints(axes, target({}, [5, 6])))).toEqual([6, 6, 0, 5, 7, 0, 5, 6, 1]);
  });

  it('N, as +Z by the smallest turn, or with up as +Y', () => {
    expectAxes({ N: [4, 0, 0] }, [[0, 0, -1], [0, 1, 0], [1, 0, 0]]);
    expectAxes({ N: [0, 1, 0] }, [[1, 0, 0], [0, 0, -1], [0, 1, 0]]);
    expectAxes({ N: [0, 0, -1] }, [[-1, 0, 0], [0, 1, 0], [0, 0, -1]]);
    expectAxes({ N: [1, 0, 0], up: [0, 0, 1] }, [[0, 1, 0], [0, 0, 1], [1, 0, 0]]);
    // An up along N, or a zero one, says nothing.
    expectAxes({ N: [1, 0, 0], up: [2, 0, 0] }, [[0, 0, -1], [0, 1, 0], [1, 0, 0]]);
    expectAxes({ N: [1, 0, 0], up: [0, 0, 0] }, [[0, 0, -1], [0, 1, 0], [1, 0, 0]]);
  });

  it('a 2-wide N as a direction in the XY plane', () => {
    expectAxes({ N: [1, 0] }, [[0, 0, -1], [0, 1, 0], [1, 0, 0]]);
  });

  it('v only where there is no N', () => {
    expectAxes({ v: [3, 0, 0] }, [[0, 0, -1], [0, 1, 0], [1, 0, 0]]);
    expectAxes({ v: [3, 0, 0], N: [0, 1, 0] }, [[1, 0, 0], [0, 0, -1], [0, 1, 0]]);
  });

  it('orient before N and up', () => {
    expectAxes({ orient: ABOUT_Z, N: [1, 0, 0], up: [0, 0, 1] }, [[0, 1, 0], [-1, 0, 0], [0, 0, 1]]);
    expectAxes({ orient: [0, 0, 0, 0] }, [[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
  });

  it('pscale times scale, on the copy\'s own axes before it turns', () => {
    expectAxes({ orient: ABOUT_Z, pscale: [2], scale: [1, 2, 3] }, [[0, 2, 0], [-4, 0, 0], [0, 0, 6]]);
  });

  it('rot after orient, and after N', () => {
    expectAxes({ orient: ABOUT_Z, rot: ABOUT_X }, [[0, 0, 1], [-1, 0, 0], [0, -1, 0]]);
    expectAxes({ N: [1, 0, 0], rot: ABOUT_Z }, [[0, 0, -1], [-1, 0, 0], [0, 1, 0]]);
  });

  it('transform over every other turn and scale', () => {
    const others = { orient: ABOUT_X, N: [1, 0, 0], rot: ABOUT_X, pscale: [9], scale: [9, 9, 9] };
    const placed: V3[] = [[0, 2, 0], [-1, 0, 0], [0, 0, 1]];
    expectAxes({ ...others, transform: placed.flat() }, placed);
    expectAxes({ ...others, transform: [0, 2, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 1, 2, 3, 1] }, placed, [6, 8, 10]);
  });

  it('pivot, which lands on P plus trans', () => {
    // The end of the z axis is the pivot, so it is the corner that lands there.
    expectAxes({ N: [1, 0, 0], pscale: [2], pivot: [0, 0, 1], trans: [10, 0, 0] },
      [[-2, 0, -2], [-2, 2, 0], [0, 0, 0]], [15, 6, 7]);
  });
});

it('refuses a placing attribute of the wrong width by name', () => {
  expect(() => copyToPoints(axes, target({ orient: [0, 0, 1] }))).toThrow(/point\.orient has size 3; expected 4/);
});

it('keeps a mirrored copy solid', () => {
  const report = analyseMesh(copyToPoints(boxGeometry({ size: [1, 2, 3] }), target({ scale: [-1, 1, 2] })));
  expect(report.problems).toEqual([]);
  expect(report.volume).toBeCloseTo(12, 10);
});

it('carries target attributes, but not the ones that place the copy', () => {
  const copied = copyToPoints(axes, target({ N: [1, 0, 0], pscale: [2], Cd: [1, 0, 0, 1] }));
  expect(Object.keys(copied.point).sort()).toEqual(['Cd', 'P']);
});

it('keeps a 2D source flat on 3D points', () => {
  const copied = copyToPoints(rectangleGeometry({ size: [2, 2] }), target({ N: [0, 1, 0], orient: ABOUT_X }));
  expect((copied.point.P as Attribute).size).toBe(2);
  expect(numbers(copied).slice(0, 2)).toEqual([6, 5]);
});

it('drills 400 holes in a plate and stands a ring of pins round it, in one graph', async () => {
  const file = fileURLToPath(new URL('./fixtures/solid-plate.cascade', import.meta.url));
  const opened = await openProjectGraph(file, JSON.parse(fs.readFileSync(file, 'utf8')));
  try {
    const cooked = await opened.cook('check', { frame: 1 });
    const read = (node: string, output: string): any => cooked.outputs.get(node)?.get(output);
    // Each hole is a 24-sided prism of radius 1.5 through 4 of plate.
    const hole = 12 * 1.5 ** 2 * Math.sin(Math.PI / 12) * 4;
    const expected = 100 * 100 * 4 - 400 * hole + 24 * (2 * 3 * 8);
    expect(read('check', 'volume')).toBeCloseTo(expected, 6);
    expect(read('check', 'solid')).toBe(true);
    expect(read('check', 'parts')).toBe(25);
    expect(read('check', 'report')).toMatchObject({ openEdges: 0, nonManifoldEdges: 0, problems: [], cavities: 0 });
    // The pins point away from the plate: 8 long, centred on a ring of radius 80.
    const pins = numbers(read('pins', 'geometry'));
    const reach = Array.from({ length: pins.length / 3 }, (_, i) => Math.hypot(pins[i * 3]!, pins[i * 3 + 1]!));
    // A pin is 2 by 3 across, and the smallest turn lays either side flat.
    expect(Math.min(...reach)).toBeGreaterThanOrEqual(76);
    expect(Math.max(...reach)).toBeLessThan(Math.hypot(84, Math.hypot(1, 1.5)));
  } finally {
    await opened.dispose();
  }
}, 60_000);
