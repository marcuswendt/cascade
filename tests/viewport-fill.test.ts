/** Fill: the Viewer cooks at the panel's shape, with the output frame kept in the middle and renders left at width x height. */
import { expect, it } from 'vitest';

import { Graph } from '@/nodes/Graph';
import { Node } from '@/nodes/Node';
import { cookedProps, cookOverrideKey, withStoredProps } from '@/nodes/cookOverrides';
import { applyOverrides, canGrowTall, fillCook, fillOverrides, fillTarget, MOVING_SCALE } from '@/editor/viewport/fillFrame';
import { detectCameraRig } from '@/editor/viewport/paramCamera';
import { readSettings } from '@/editor/viewport/viewportControls';

const square = { width: 1024, height: 1024 };

function subject(props: Record<string, unknown>) {
  const graph = new Graph(), node = new Node('volume', 'Test', graph);
  graph.addElement(node);
  for (const [name, value] of Object.entries(props)) node.param(name, value, { type: typeof value === 'number' ? 'float' : 'string' } as never);
  return node;
}

it('takes a node with a numeric width and height and a camera in its own props', () => {
  const target = fillTarget(subject({ width: 1024, height: 1024, yaw: 0, pitch: 10, zoom: 1 }));
  expect(target).toMatchObject({ width: 'width', height: 'height' });
  expect(target?.rig.roles.zoom).toBe('zoom');
  expect(fillTarget(subject({ width: 1024, yaw: 0, pitch: 10 }))).toBeNull();
  expect(fillTarget(subject({ width: 1024, height: 1024, pitch: 10 }))).toBeNull();
  expect(fillTarget(subject({ width: 0, height: 1024, yaw: 0, pitch: 10 }))).toBeNull();
  expect(fillTarget(null)).toBeNull();
});

it('grows only sideways in a wide panel, never past the frame height', () => {
  expect(fillCook({ width: 2000, height: 1000 }, square, false, true)).toEqual({ width: 2000, height: 1000, grow: 1 });
  // A panel with more pixels than the node renders at: the frame keeps its own density.
  expect(fillCook({ width: 4000, height: 2000 }, square, false, true)).toEqual({ width: 2048, height: 1024, grow: 1 });
});

it('grows tall by dividing zoom when the panel is taller than the frame', () => {
  const node = subject({ width: 1024, height: 1024, yaw: 0, pitch: 10, zoom: 2 }), target = fillTarget(node)!;
  expect(canGrowTall(target.rig, { zoom: 2 })).toBe(true);
  const cook = fillCook({ width: 1000, height: 2000 }, square, false, true);
  expect(cook).toEqual({ width: 1000, height: 2000, grow: 2 });
  expect(fillOverrides(target, cook)).toEqual({ width: 1000, height: 2000, zoom: 1 });
});

it('widens an orbit fov by the grow factor of its half-angle tangent', () => {
  const node = subject({ width: 1024, height: 1024, yaw: 0, pitch: 10, fov: 60 }), target = fillTarget(node)!;
  expect(canGrowTall(target.rig, { fov: 60 })).toBe(true);
  const out = fillOverrides(target, { width: 1000, height: 2000, grow: 2 });
  expect(out.fov).toBeCloseTo((2 * Math.atan(2 * Math.tan(Math.PI / 6)) * 180) / Math.PI, 6);
  expect(out.fov).toBeCloseTo(98.21, 2);
  // A wider cook leaves the camera alone.
  expect(fillOverrides(target, { width: 2000, height: 1000, grow: 1 })).toEqual({ width: 2000, height: 1000 });
});

it('letterboxes a tall panel when the camera cannot show more above and below', () => {
  const rig = detectCameraRig([{ name: 'yaw', value: 0 }, { name: 'pitch', value: 0 }])!;
  expect(canGrowTall(rig, {})).toBe(false);
  // A fov that is not an orbit's (an ortho mode) cannot grow either.
  const moded = detectCameraRig([{ name: 'yaw', value: 0 }, { name: 'pitch', value: 0 }, { name: 'fov', value: 40 },
    { name: 'camera', value: 'ortho', options: { choices: [{ value: 'ortho' }, { value: 'orbit' }] } }])!;
  expect(canGrowTall(moded, { fov: 40, mode: 'ortho' })).toBe(false);
  const cook = fillCook({ width: 1000, height: 2000 }, square, false, false);
  expect(cook).toEqual({ width: 1000, height: 1000, grow: 1 });
  expect(cook.width / cook.height).toBe(square.width / square.height);
});

it('cooks at half the density while the camera or panel moves', () => {
  expect(MOVING_SCALE).toBe(0.5);
  expect(fillCook({ width: 2000, height: 1000 }, square, true, true)).toEqual({ width: 1000, height: 500, grow: 1 });
  expect(fillCook({ width: 1000, height: 2000 }, square, true, true)).toEqual({ width: 500, height: 1000, grow: 2 });
});

it('cooks with the substitutes while the stored props, and exports, keep width x height', async () => {
  const node = subject({ width: 1024, height: 1024, yaw: 0, pitch: 10, zoom: 2 }), target = fillTarget(node)!;
  const next = fillOverrides(target, { width: 1000, height: 2000, grow: 2 });
  expect(applyOverrides(node, {}, next)).toBe(true);
  expect(cookedProps(node)).toMatchObject({ width: 1000, height: 2000, zoom: 1 });
  expect(node.parameters.find(p => p.name === 'width')?.value).toBe(1024);
  expect(cookOverrideKey(node)).toBe('width=1000,height=2000,zoom=1');
  expect(applyOverrides(node, next, next)).toBe(false);
  // A wider panel drops the zoom substitute.
  expect(applyOverrides(node, next, { width: 2000, height: 1000 })).toBe(true);
  expect(cookedProps(node)).toMatchObject({ width: 2000, height: 1000, zoom: 2 });
  await withStoredProps(async () => {
    expect(applyOverrides(node, {}, { width: 3000, height: 1000 })).toBe(false);
  });
  expect(applyOverrides(node, { width: 2000, height: 1000 }, {})).toBe(true);
  expect(cookOverrideKey(node)).toBe('');
});

it('remembers Fill or Original, and leaves it to the mode until chosen', () => {
  expect(readSettings(null).fill).toBeNull();
  expect(readSettings('{"fill":true}').fill).toBe(true);
  expect(readSettings('{"fill":false}').fill).toBe(false);
  expect(readSettings('{"fill":"yes"}').fill).toBeNull();
});
