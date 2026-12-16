/** The overlay's projection agrees with the parameter camera, at any preview size. */
import { describe, expect, it } from 'vitest';

import { cookedProps, setCookOverride } from '../src/nodes/cookOverrides';
import type { Node } from '../src/nodes/Node';
import { frameChanges } from '../src/editor/viewport/frameCamera';
import { detectCameraRig, panChanges, readCamera, type CameraParam } from '../src/editor/viewport/paramCamera';
import { cameraFromRig, projector } from '../src/editor/viewport/projection';

const params = (over: Record<string, number> = {}): CameraParam[] =>
  Object.entries({ yaw: 30, pitch: 20, camDist: 5, fov: 40, zoom: 1, offsetX: 0, offsetY: 0, ...over }).map(([name, value]) => ({ name, value }));
const camera = (over: Record<string, number> = {}) => {
  const list = params(over), rig = detectCameraRig(list)!;
  return cameraFromRig(rig, readCamera(rig, list));
};

describe('projection', () => {
  it('puts the orbit centre in the middle and a fitted height at the edge', () => {
    const view = projector(camera({ yaw: 0, pitch: 0 }), 16 / 9);
    expect(view.project([0, 0, 0])).toEqual([0.5, 0.5]);
    const half = 5 * Math.tan(20 * Math.PI / 180);
    expect(view.project([0, half, 0])![1]).toBeCloseTo(0);
    expect(view.project([half * 16 / 9, 0, 0])![0]).toBeCloseTo(1);
  });

  it('sees +x on the left from behind, and nothing behind the eye', () => {
    const view = projector(camera({ yaw: 180, pitch: 0 }), 1);
    expect(view.project([1, 0, 0])![0]).toBeLessThan(0.5);
    expect(view.project([0, 0, -6])).toBeNull();
    expect(view.segment([0, 0, 0], [0.5, 0, -6])).not.toBeNull();
  });

  it('casts the ray back through the projected point, panned and zoomed', () => {
    const view = projector(camera({ zoom: 1.7, offsetX: 0.4, offsetY: -0.2 }), 1.5);
    const point = [0.3, -0.5, 0.8] as const;
    const ray = view.ray(...view.project(point)!);
    const t = Math.hypot(...point.map((p, i) => p - ray.origin[i]!));
    point.forEach((p, i) => expect(ray.origin[i]! + ray.direction[i]! * t).toBeCloseTo(p));
  });

  it('moves the content by the pixels a pan drag moved', () => {
    const list = params({ zoom: 1.3 }), rig = detectCameraRig(list)!;
    const changes = panChanges(rig, readCamera(rig, list), 40, -25, 500);
    const moved = params({ zoom: 1.3, ...Object.fromEntries(changes.map(c => [c.name, c.value as number])) });
    const [x, y] = projector(cameraFromRig(rig, readCamera(rig, moved)), 2).project([0, 0, 0])!;
    expect((x - 0.5) * 1000).toBeCloseTo(40, 0);
    expect((y - 0.5) * 500).toBeCloseTo(-25, 0);
  });

  it('reads the camera props in the units a hook declares: pan, parallel height and Frame', () => {
    const measures = { orthoHeight: 2.2, panHeight: 2.2 };
    const flat = [...params({ camDist: 9, zoom: 1.3 }), { name: 'camera', value: 'front', options: { choices: [{ value: 'front' }, { value: 'orbit' }] } }];
    for (const list of [params({ camDist: 9, zoom: 1.3 }), flat]) {
      const rig = detectCameraRig(list, measures)!, values = readCamera(rig, list);
      const changes = panChanges(rig, values, 40, -25, 500);
      expect(changes[0]!.value).toBeCloseTo(-40 * 2.2 / 1.3 / 500, 3);
      const moved = { ...values, panX: changes[0]!.value, panY: changes[1]!.value };
      expect((projector(cameraFromRig(rig, moved), 2).project([0, 0, 0])![0] - 0.5) * 1000).toBeCloseTo(40, 0);
    }
    const rig = detectCameraRig(flat, measures)!, values = readCamera(rig, flat);
    expect(projector(cameraFromRig(rig, { ...values, zoom: 1 }), 1).project([0, 1.1, 0])![1]).toBeCloseTo(0);
    const zoom = frameChanges(rig, values, { center: [0, 0, 0], radius: 1 }, 1).find(change => change.name === 'zoom')!.value as number;
    expect(projector(cameraFromRig(rig, { ...values, zoom }), 1).project([0, 1, 0])![1]).toBeCloseTo(0.075);
  });
});

it('a cook override reaches the cook and never the stored value', () => {
  const node = { parameters: [{ name: 'steps', value: 96 }] } as unknown as Node;
  expect(setCookOverride(node, 'steps', 24)).toBe(true);
  expect(setCookOverride(node, 'steps', 24)).toBe(false);
  expect(cookedProps(node)).toEqual({ steps: 24 });
  expect(node.parameters[0]!.value).toBe(96);
  setCookOverride(node, 'steps', undefined);
  expect(cookedProps(node)).toEqual({ steps: 96 });
});
