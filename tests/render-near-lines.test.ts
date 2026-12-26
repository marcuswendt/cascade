import { CAMERA_DEFAULTS, type Camera } from '@cascade/contracts';
import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';

import { renderScene } from '../packages/runtime/src/geometry/render.js';
import { solidShader } from '../packages/runtime/src/geometry/shade.js';
import { cube, strokes, type V } from './fixtures/viewport-gpu-shapes';

/** At z = 5, looking down -z: a z above 5 is behind it. */
const camera: Camera = { ...CAMERA_DEFAULTS, translate: [0, 0, 5], resolution: [200, 200] };
/** Pixels per unit at the distance 1, from the default lens. */
const LENS = (100 * 2 * camera.focal) / camera.aperture;
/** Half the width of a line and 2 more: how far past the frame a cut end may be. */
const REACH = 3;

type Run = [number, number][];

/** The runs of a path as they reach the canvas, points alone left out. */
function runs(points: readonly V[], closed = false, { over = {}, solid = false }: { over?: Partial<Camera>; solid?: boolean } = {}): Run[] {
  const found: Run[] = [];
  const canvas = createCanvas(200, 200);
  const context = canvas.getContext('2d');
  const { moveTo, lineTo } = context;
  context.moveTo = (x: number, y: number) => { found.push([[x, y]]); moveTo.call(context, x, y); };
  context.lineTo = (x: number, y: number) => { found[found.length - 1]!.push([x, y]); lineTo.call(context, x, y); };
  renderScene([...(solid ? [cube([0, 0, 0], 0.5)] : []), strokes([{ points, width: 2, closed }])], {
    camera: { ...camera, ...over }, size: [200, 200], stroke: [1, 1, 1, 1], strokeWidth: 2, opacity: 1, pointRadius: 2, drawPoints: false,
    surface: () => canvas as never, ...(solid && { shade: solidShader() }),
  });
  return found.filter((run) => run.length > 1);
}

const near = ([x, y]: readonly number[], to: readonly number[]) => {
  expect(x).toBeCloseTo(to[0]!, 6);
  expect(y).toBeCloseTo(to[1]!, 6);
};
const onEdge = ([x, y]: readonly number[]) =>
  expect(Math.max(Math.abs(x! - 100), Math.abs(y! - 100))).toBeCloseTo(100 + REACH, 6);

describe('lines that pass the camera', () => {
  it('cuts a line with one end behind, at either end', () => {
    // Along x = 1, y = -0.5: its picture is straight away from the middle.
    const [there] = runs([[1, -0.5, 0], [1, -0.5, 9]]);
    near(there![0]!, [100 + LENS / 5, 100 + LENS / 10]);
    near(there![1]!, [203, 151.5]);
    const back = runs([[1, -0.5, 9], [1, -0.5, 0]]);
    expect(back).toHaveLength(1);
    near(back[0]![0]!, there![1]!);
    near(back[0]![back[0]!.length - 1]!, there![0]!);
  });

  it('cuts just in front of the camera when that is in the picture', () => {
    // Through the eye itself, where x / w is 0 / 0: all of it is one place on the screen.
    const [run] = runs([[0.2, 0, 4], [-0.2, 0, 6]]);
    near(run![0]!, [100 + 0.2 * LENS, 100]);
    near(run![1]!, [100 + 0.2 * LENS, 100]);
  });

  it('draws nothing of a line behind the camera, or in front of it only out of the frame', () => {
    expect(runs([[1, 0, 6], [-1, 0, 9]])).toEqual([]);
    expect(runs([[1, 0, 5], [-1, 0, 5]])).toEqual([]);
    expect(runs([[50, 0, 4], [50, 0, 9]])).toEqual([]);
  });

  it('keeps the runs either side of the middle of a path', () => {
    const found = runs([[-1, 0, -1], [-1, 0.5, 0], [-0.5, 0.5, 8], [0.5, 0.5, 8], [1, 0.5, 0], [1, 0, -1]]);
    expect(found.map((run) => run.length)).toEqual([3, 3]);
    near(found[0]![1]!, [100 - LENS / 5, 100 - LENS / 10]);
    onEdge(found[0]![2]!);
    onEdge(found[1]![0]!);
    near(found[1]![1]!, [100 + LENS / 5, 100 - LENS / 10]);
  });

  it('opens a closed path where it is cut', () => {
    const square: V[] = [[-1, -0.5, 0], [1, -0.5, 0], [1, -0.5, 9], [-1, -0.5, 9]];
    const found = runs(square, true);
    expect(found.map((run) => run.length)).toEqual([3, 2]);
    onEdge(found[0]![2]!);
    onEdge(found[1]![0]!);
    near(found[1]![1]!, found[0]![0]!);
    // From a vertex behind, the same line is one run.
    expect(runs([...square.slice(2), ...square.slice(0, 2)], true).map((run) => run.length)).toEqual([4]);
  });

  it('leaves a path in front of the camera, and an orthographic one, whole', () => {
    expect(runs([[-1, 0, 0], [0, 1, 0], [40, 0, 4]], true).map((run) => run.length)).toEqual([4]);
    const [flat] = runs([[-0.5, 0, 0], [0.5, 0, 99]], false, { over: { projection: 'orthographic', orthowidth: 2 } });
    expect(flat).toEqual([[50, 100], [150, 100]]);
  });

  it('hides a cut line behind a face, and keeps its end by the frame', () => {
    const found = runs([[-2, 0, 9], [0, 0, -3]], false, { solid: true });
    expect(found).toHaveLength(1);
    onEdge(found[0]![0]!);
    // The cube's front face is at z = 0.5, its side at x = -0.5.
    const [x] = found[0]![found[0]!.length - 1]!;
    expect(x).toBeGreaterThan(0);
    expect(x).toBeLessThan(100);
  });

  it('sends the canvas no far or broken coordinates', () => {
    for (const x of [0, 1e-9, 1e-3, 1, 1e6])
      for (const behind of [5, 5 + 1e-12, 6, 1e9])
        for (const solid of [false, true])
          for (const [px, py] of runs([[0.2, 0.1, 0], [x, x / 2, behind]], false, { solid }).flat())
            expect(Math.max(Math.abs(px - 100), Math.abs(py - 100)), `${x} ${behind} ${solid}`).toBeLessThanOrEqual(100 + REACH + 1e-6);
  });
});
