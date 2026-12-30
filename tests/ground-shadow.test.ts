/** The ground shadow of `cascade.geo.Render`, and the Camera's fit to a wired scene. */
import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';

import { CAMERA_DEFAULTS, LIGHT_DEFAULTS, type Camera, type Scene } from '@cascade/contracts';
import { projectionMatrix, viewMatrix } from '../packages/runtime/src/camera/index.js';
import { executeCamera } from '../packages/runtime/src/builtins/core/camera.js';
import { frameScene } from '../packages/runtime/src/geometry/frame.js';
import { groundShadow, layShadow } from '../packages/runtime/src/geometry/groundShadow.js';
import { boxGeometry } from '../packages/runtime/src/geometry/solids.js';

const box = boxGeometry({ size: [2, 1, 1], center: [3, 2, -1], divisions: [1, 1, 1] } as never);
const scene = (lights: Scene['lights'] = []): Scene => ({ geometry: [box], camera: null, lights });
const above: Camera = { ...CAMERA_DEFAULTS, translate: [3, 10, -1], rotate: [-90, 0, 0], resolution: [100, 100] };

describe('ground shadow', () => {
  it('lies under the lowest point, dark in the middle and clear outside', () => {
    const shadow = groundShadow(scene(), above, 0)!;
    expect(shadow.ground).toBeCloseTo(1.5);
    expect(shadow.at(3, -1)).toBe(1);
    expect(shadow.at(4.2, -1)).toBe(0);
  });

  it('softens the edge, not the middle', () => {
    const shadow = groundShadow(scene(), above, 1)!;
    expect(shadow.at(3, -1)).toBeGreaterThan(0.9);
    expect(shadow.at(4.2, -1)).toBeGreaterThan(0);
    expect(shadow.at(4.2, -1)).toBeLessThan(0.6);
  });

  it('follows the first distant light that points down', () => {
    const sun = (direction: [number, number, number]) => ({ ...LIGHT_DEFAULTS, type: 'distant' as const, direction });
    const shadow = groundShadow(scene([sun([-1, 1, 0]), sun([1, -1, 0])]), above, 0)!;
    expect(shadow.at(4.8, -1)).toBe(1);
    expect(shadow.at(1.8, -1)).toBe(0);
  });

  it('draws nothing from below the floor, or with no shaded faces', () => {
    expect(groundShadow(scene(), { ...above, translate: [3, 1, -1] }, 0)).toBeUndefined();
    expect(groundShadow({ ...scene(), geometry: [] }, above, 0)).toBeUndefined();
  });

  it('goes over the background and behind the picture', () => {
    const canvas = createCanvas(100, 100);
    const context = canvas.getContext('2d');
    context.fillStyle = 'rgb(255, 0, 0)';
    context.fillRect(0, 0, 50, 100);
    layShadow(canvas as never, above, groundShadow(scene(), above, 0)!, { amount: 0.5, background: [1, 1, 1, 1] as never });
    const pixel = (x: number, y: number) => [...context.getImageData(x, y, 1, 1).data];
    expect(pixel(45, 50)).toEqual([255, 0, 0, 255]);
    expect(pixel(55, 50)[0]).toBeCloseTo(127, -1);
    expect(pixel(97, 3)).toEqual([255, 255, 255, 255]);
  });
});

describe('Camera frame', () => {
  /** The furthest any corner of the box reaches across and up the frame, 1 being its edge. */
  function reach(camera: Camera): [number, number] {
    const view = viewMatrix(camera), projection = projectionMatrix(camera), { data } = box.point.P!;
    const times = (m: readonly number[], v: number[]) => [0, 1, 2, 3].map((row) => v.reduce((sum, value, i) => sum + m[i * 4 + row]! * value, 0));
    let x = 0, y = 0;
    for (let at = 0; at < data.length; at += 3) {
      const clip = times(projection, times(view, [Number(data[at]), Number(data[at + 1]), Number(data[at + 2]), 1]));
      x = Math.max(x, Math.abs(clip[0]! / clip[3]!));
      y = Math.max(y, Math.abs(clip[1]! / clip[3]!));
    }
    return [x, y];
  }

  it.each(['perspective', 'orthographic'] as const)('fits the tighter axis to the margin, %s, without turning', (projection) => {
    for (const resolution of [[1600, 400], [400, 1600]] as const) {
      const camera: Camera = { ...CAMERA_DEFAULTS, rotate: [-25, 40, 10], projection, resolution };
      const framed = frameScene(camera, box, 0.1);
      expect(Math.max(...reach(framed))).toBeCloseTo(0.8, 5);
      expect(framed.rotate).toEqual(camera.rotate);
    }
  });

  it('leaves the camera alone for an empty scene, and when nothing is wired', () => {
    expect(frameScene(above, { ...scene(), geometry: [] }, 0.1)).toBe(above);
    let output: Camera | undefined;
    const inputs = { translate: [1, 2, 3], rotate: [0, 0, 0], focal: 50, lookat: [0, 0, 0], up: [0, 1, 0], spin: 0 };
    void executeCamera({ inputs, props: { frameMargin: 0.1 }, outputs: { camera: { set: (value: Camera) => { output = value; } } } } as never);
    expect(output!.translate).toEqual([1, 2, 3]);
  });
});
