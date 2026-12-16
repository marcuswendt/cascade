/** Overlay, selection, handles, framing and keys of the Viewer's hook tools. */
import { describe, expect, it, vi } from 'vitest';

import type { ViewportHook, ViewportObject } from '../packages/contracts/src/index';
import type { Node } from '../src/nodes/Node';
import { moduleNodeFunction } from '../src/nodes/definition/projectDefinition';
import { viewportHookOf } from '../src/nodes/viewportHooks';
import { frameChanges, holdPivot, centerChanges, screenPlace } from '../src/editor/viewport/frameCamera';
import { drawOverlay, evaluateHook, focusBall, pickObject, silhouette } from '../src/editor/viewport/overlayScene';
import { detectCameraRig, orbitChanges, readCamera } from '../src/editor/viewport/paramCamera';
import { beginHandleDrag, handleParts, hitHandle, type HandleTool } from '../src/editor/viewport/transformHandles';
import { parameterGesture, readSettings, viewportAction } from '../src/editor/viewport/viewportControls';

const items = [{ id: 'a', position: [0.5, 0.2, 0], angle: { z: 0 }, size: 1 }, { id: 'b', position: [0, 0, -2], angle: { z: 0 }, size: 1 }];
const params = (over: Record<string, unknown> = {}): Array<{ name: string; value: unknown }> => Object.entries({ yaw: 0, pitch: 0, camDist: 5, fov: 40, zoom: 1, offsetX: 0, offsetY: 0, objects: JSON.stringify(items), ...over })
  .map(([name, value]) => ({ name, value }));
const hook: ViewportHook = ({ props }) => ({
  objects: (JSON.parse(props.objects as string) as typeof items).map(({ id, position, size, angle }): ViewportObject => ({
    id, prop: 'objects', pivot: position as [number, number, number], rotation: [0, 0, angle.z], bounds: { center: position as [number, number, number], radius: 0.5 * size },
    primitives: [{ kind: 'sphere', center: position as [number, number, number], radius: 0.5 * size }],
    handles: {
      move: { list: 'objects', item: id, target: 'position' }, rotate: { list: 'objects', item: id, target: [null, null, 'angle.z'] },
      scale: { list: 'objects', item: id, target: 'size', max: 3 },
    },
  })),
  grid: { size: 2, step: 1 }, axes: {},
});
const at = (over?: Record<string, unknown>, aspect = 1.6) => evaluateHook(hook, 'n', params(over), aspect, null)!;

describe('overlay', () => {
  it('draws the sphere outline where its tangent rays meet the picture', () => {
    const overlay = at({ yaw: 35, pitch: 20, offsetX: 0.2 }), center = overlay.objects[0]!.pivot;
    for (const point of silhouette(overlay.camera, overlay.view, { center, radius: 0.5 })) {
      const { origin, direction } = overlay.view.ray(...overlay.view.project(point)!);
      const to = center.map((c, i) => c - origin[i]!), along = to.reduce((sum, t, i) => sum + t * direction[i]!, 0);
      expect(Math.sqrt(to.reduce((sum, t) => sum + t * t, 0) - along * along)).toBeCloseTo(0.5, 5);
    }
  });

  it('shows wires, grid and axes only when asked, and the selected object always', () => {
    const none = { wires: false, grid: false, axes: false, selected: null };
    expect(drawOverlay(at(), none)).toEqual({ strokes: [], marks: [] });
    expect(drawOverlay(at(), { ...none, selected: 'a' }).strokes.length).toBeGreaterThan(0);
    expect(drawOverlay(at(), { ...none, grid: true }).strokes).toHaveLength(6);
    expect(drawOverlay(at(), { ...none, axes: true }).marks.map(mark => mark.text)).toEqual(expect.arrayContaining(['X', 'Y']));
    expect(new Set(drawOverlay(at(), { ...none, wires: true }).strokes.map(stroke => stroke.alpha)).size).toBeGreaterThan(1);
  });
});

it('picks the nearest bounds, or what the hook says', () => {
  const overlay = at({ objects: JSON.stringify([items[1], { ...items[0], position: [0, 0, 0] }]) });
  expect(pickObject(overlay, 0.5, 0.5)?.id).toBe('a');
  expect(pickObject(overlay, 0.02, 0.02)).toBeNull();
  expect(pickObject({ ...overlay, scene: { hitTest: () => 'b' } }, 0.5, 0.5)?.id).toBe('b');
});

describe('handles', () => {
  const drag = (tool: HandleTool, axis: number | null, from: [number, number] | null, by: [number, number], over?: Record<string, unknown>) => {
    const overlay = at(over), object = overlay.objects[0]!, frame = { view: overlay.view, width: 800, height: 500 }, list = params(over);
    const part = handleParts(object, tool, frame, list).find(candidate => candidate.axis === axis)!;
    const [x, y] = from ?? part.points[part.points.length - 1]!;
    expect(hitHandle(handleParts(object, tool, frame, list), x, y)?.axis).toBe(axis);
    const update = beginHandleDrag({ object, tool, part, frame, params: list, x, y })!;
    const item = (px: number, py: number) => JSON.parse(update(px, py)[0]!.value as string) as typeof items;
    return { moved: item(x + by[0], y + by[1]), back: item(x, y), overlay };
  };

  it('moves along one axis by the pixels dragged, and back to the start exactly', () => {
    const { moved, back, overlay } = drag('move', 0, null, [60, 25]);
    expect(moved[0]!.position.slice(1)).toEqual([0.2, 0]);
    const x = (position: number[]) => overlay.view.project(position as [number, number, number])![0] * 800;
    expect(x(moved[0]!.position) - x(items[0]!.position)).toBeCloseTo(60, 0);
    expect(moved[1]).toEqual(items[1]);
    expect(back).toEqual(items);
  });

  it('moves freely in the view plane, turns one angle and scales one number', () => {
    const free = drag('move', null, null, [40, -30]).moved[0]!.position;
    expect(free[0]).toBeGreaterThan(0.5); expect(free[1]).toBeGreaterThan(0.2); expect(free[2]).toBeCloseTo(0);
    const overlay = at(), pivot = overlay.view.project(overlay.objects[0]!.pivot)!, cx = pivot[0] * 800, cy = pivot[1] * 500;
    const ring = handleParts(overlay.objects[0]!, 'rotate', { view: overlay.view, width: 800, height: 500 }, params())[0]!;
    const r = Math.hypot(ring.points[0]![0] - cx, ring.points[0]![1] - cy);
    expect(drag('rotate', 2, [cx + r, cy], [-r, -r]).moved[0]!.angle.z).toBeCloseTo(90, 0);
    expect(drag('scale', null, null, [50, 0]).moved[0]!.size).toBe(1.5);
    expect(drag('scale', null, null, [500, 0]).moved[0]!.size).toBe(3);
  });

  it('lets the node turn a position into props of its own', () => {
    const overlay = at(), frame = { view: overlay.view, width: 800, height: 500 };
    const polar = ([x, y, z]: readonly [number, number, number]) => ({ angle: Math.atan2(y, x) / Math.PI * 180, distance: Math.hypot(x, y, z) });
    const object: ViewportObject = { id: 'b', pivot: [1, 0, 0], handles: { move: { unit: 2, write: polar } } };
    const parts = handleParts(object, 'move', frame, []), part = parts.find(candidate => candidate.axis === 0)!, [x, y] = part.points[1]!;
    const update = beginHandleDrag({ object, tool: 'move', part, frame, params: [], x, y })!;
    expect(update(x, y)).toEqual([{ name: 'angle', value: 0 }, { name: 'distance', value: 0.5 }]);
    expect(update(x + 40, y)[1]!.value).toBeGreaterThan(0.5);
    expect(update(x + 40, y)[0]!.value).toBe(0);
  });

  it('points along a handle\'s own axes where it gives them', () => {
    const overlay = at(), frame = { view: overlay.view, width: 800, height: 500 };
    const tip = (own?: [number, number, number]) => {
      const object = { ...overlay.objects[0]!, rotation: [0, 0, 90] as [number, number, number] };
      const scale = { target: ['sx', 'sy', 'sz'] as [string, string, string], rotation: own };
      const points = handleParts({ ...object, handles: { scale } }, 'scale', frame, [...params(), ...['sx', 'sy', 'sz'].map(name => ({ name, value: 1 }))]).find(part => part.axis === 0)!.points;
      const from = points[0]!, to = points[points.length - 1]!;
      return [Math.round(to[0] - from[0]), Math.round(to[1] - from[1])] as const;
    };
    const turned = tip(), own = tip([0, 0, 0]);
    expect([Math.abs(turned[0]), Math.sign(turned[1])]).toEqual([0, -1]);
    expect([Math.sign(own[0]), Math.abs(own[1])]).toEqual([1, 0]);
  });

  it('is one undo entry for a drag, written to the live node, and none for a press', () => {
    const order: string[] = [];
    const make = () => { const node = { id: 'n', parameters: params(), setParameter: (name: string, value: unknown) => { order.push(name); node.parameters.find(p => p.name === name)!.value = value; } }; return node; };
    let node = make();
    const write = parameterGesture(() => node as unknown as Node, () => order.push('history'));
    expect(write([{ name: 'yaw', value: 0 }])).toBe(false);
    write([{ name: 'yaw', value: 3 }]);
    node = make();
    write([{ name: 'yaw', value: 5 }]);
    expect(order).toEqual(['history', 'yaw', 'yaw']);
    expect(node.parameters[0]!.value).toBe(5);
  });
});

describe('framing', () => {
  const apply = (list: ReturnType<typeof params>, changes: ReadonlyArray<{ name: string; value: unknown }>) => list.map(p => ({ ...p, ...changes.find(change => change.name === p.name) }));
  const rig = detectCameraRig(params())!;

  it('centres and fits the selected object at any angle and aspect', () => {
    for (const aspect of [0.5, 1.6]) {
      const list = params({ yaw: 50, pitch: 25 }), ball = focusBall(at({ yaw: 50, pitch: 25 }, aspect), 'a')!;
      const framed = apply(list, frameChanges(rig, readCamera(rig, list), ball, aspect)), overlay = evaluateHook(hook, 'n', framed, aspect, 'a')!;
      const outline = silhouette(overlay.camera, overlay.view, ball).map(point => overlay.view.project(point)!);
      const reach = Math.max(...outline.flatMap(([x, y]) => [Math.abs(x - 0.5) * 2, Math.abs(y - 0.5) * 2]));
      expect(reach).toBeCloseTo(0.85, 2);
    }
  });

  it('keeps the pivot in place through an orbit', () => {
    const start = params({ yaw: 10 }), point = [0.5, 0.2, 0] as const;
    let list = apply(start, centerChanges(rig, readCamera(rig, start), point));
    for (let i = 0; i < 20; i++) { const values = readCamera(rig, list); list = apply(list, holdPivot(rig, values, orbitChanges(rig, values, 15, 4), point)); }
    const place = screenPlace(rig, readCamera(rig, list), point)!;
    expect(Math.hypot(...place)).toBeLessThan(0.002);
    expect(list.find(p => p.name === 'yaw')!.value).toBeCloseTo(-110);
  });
});

it('leaves a key to the graph, to text fields and to modified presses', () => {
  const key = (name: string, over: object = {}) => ({ key: name, target: null, ...over }) as unknown as KeyboardEvent;
  expect(viewportAction(key('f'), undefined)).toBe('frame');
  expect(viewportAction(key('Escape'), undefined)).toBe('deselect');
  expect(viewportAction(key('f'), { shortcuts: [{ key: 'F', param: 'x', toggle: true }] } as never)).toBeNull();
  expect(viewportAction(key('f', { metaKey: true }), undefined)).toBeNull();
  expect(viewportAction(key('f', { target: { closest: () => ({}) } }), undefined)).toBeNull();
  expect(readSettings('{"overlay":"always","tool":"nope"}')).toMatchObject({ overlay: 'always', tool: 'move' });
});

it('registers the hook of a compiled module on its node', async () => {
  const node = { id: 'n' } as Node, execute = vi.fn();
  moduleNodeFunction(node, 'm', Promise.resolve({ execute, viewport: hook } as never));
  await Promise.resolve(); await Promise.resolve();
  expect(viewportHookOf(node)).toBe(hook);
});
