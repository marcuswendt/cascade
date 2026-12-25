import { createCanvas } from '@napi-rs/canvas';
import { CAMERA_DEFAULTS, type Camera, type Geometry } from '@cascade/contracts';
import { GeometryBuilder } from '../packages/runtime/src/geometry/builder.js';
import { describe, expect, it } from 'vitest';

import { renderScene, type RenderOptions } from '../packages/runtime/src/geometry/render.js';
import { solidShader } from '../packages/runtime/src/geometry/shade.js';

type V = [number, number, number];

/** Two quads that share an edge, facing +z, spanning x -1..1 at depth z. */
function sheet(z = 0, size = 1): Geometry {
  const builder = new GeometryBuilder({ positionSize: 3 });
  const p = (x: number, y: number) => builder.addPoint(x * size, y * size, z);
  const [a, b, c, d, e, f] = [p(-1, -1), p(0, -1), p(1, -1), p(1, 1), p(0, 1), p(-1, 1)];
  builder.addPrimitive([a, b, e, f], { closed: true, kind: 'poly' });
  builder.addPrimitive([b, c, d, e], { closed: true, kind: 'poly' });
  return builder.build();
}

function line(from: V, to: V): Geometry {
  const builder = new GeometryBuilder({ positionSize: 3 });
  builder.addPrimitive([builder.addPoint(...from), builder.addPoint(...to)], { closed: false, kind: 'poly' });
  return builder.build();
}

const camera: Camera = { ...CAMERA_DEFAULTS, translate: [0, 0, 5], resolution: [200, 200] };

function draw(scene: Geometry[], over: Partial<RenderOptions> = {}) {
  const canvas = renderScene(scene, {
    camera,
    size: [200, 200],
    stroke: [1, 0, 0, 1],
    strokeWidth: 2,
    opacity: 1,
    pointRadius: 2,
    drawPoints: false,
    surface: (w, h) => createCanvas(w, h) as never,
    shade: solidShader([0, 1, 0, 1]),
    ...over,
  }) as never as ReturnType<typeof createCanvas>;
  const data = canvas.getContext('2d').getImageData(0, 0, 200, 200).data;
  return (x: number, y: number) => [...data.slice((y * 200 + x) * 4, (y * 200 + x) * 4 + 4)];
}

describe('shaded faces', () => {
  for (const projection of ['perspective', 'orthographic'] as const) {
    const view = { camera: { ...camera, projection, orthowidth: 5 } };

    it(`fills faces without seams, ${projection}`, () => {
      const at = draw([sheet()], view);
      const [r, g, b, a] = at(100, 100);
      expect([r, b, a]).toEqual([0, 0, 255]);
      expect(g).toBeGreaterThan(100);
      // The shared edge is not stroked and not thinner than the faces.
      for (let y = 70; y < 130; y += 1) expect(at(100, y)).toEqual(at(90, y));
      expect(at(2, 2)[3]).toBe(0);
    });

    it(`hides a line behind and keeps one in front, ${projection}`, () => {
      const behind = draw([line([-2, 0, -1], [2, 0, -1]), sheet()], view);
      expect(behind(100, 100)[0]).toBe(0);
      const front = draw([sheet(), line([-2, 0, 1], [2, 0, 1])], view);
      expect(front(100, 100)[0]).toBeGreaterThan(200);
      // The part of the hidden line beyond the surface still shows.
      expect(draw([line([-4, 0, -1], [4, 0, -1]), sheet()], view)(8, 100)[0]).toBeGreaterThan(200);
    });

    it(`draws the nearer surface whatever the order, ${projection}`, () => {
      const near = sheet(1, 0.3);
      expect(draw([near, sheet()], view)(100, 100)).toEqual(draw([sheet(), near], view)(100, 100));
      expect(draw([near, sheet()], view)(100, 100)).toEqual(draw([near], view)(100, 100));
    });
  }

  it('uses Cd before the fill', () => {
    const geometry = sheet();
    const coloured: Geometry = {
      ...geometry,
      primitive: { Cd: { storage: 'f32', size: 4, data: new Float32Array([0, 0, 1, 1, 0, 0, 1, 1]) } as never },
    };
    const [r, g, b] = draw([coloured])(100, 100);
    expect([r, g]).toEqual([0, 0]);
    expect(b).toBeGreaterThan(100);
  });

  it('leaves a lone face stroked', () => {
    const builder = new GeometryBuilder({ positionSize: 3 });
    const points = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => builder.addPoint(x!, y!, 0));
    builder.addPrimitive(points, { closed: true, kind: 'poly' });
    expect(draw([builder.build()])(100, 100)[3]).toBe(0);
  });
});
