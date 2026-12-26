// @vitest-environment jsdom
/** The buffers of the 3D view on the graphics card, and what it does when the card fails. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Camera, Geometry, Light } from '../packages/contracts/src/index';
import { createGeometry, LIGHT_DEFAULTS } from '../packages/contracts/src/index';
import type { ViewGpu } from '@/editor/viewport/gpu/viewGpu';
import { lineShape, packedGeometry } from './packed-fixture';

const card = vi.hoisted(() => ({
  live: new Set<object>(),
  uploads: [] as string[],
  draws: 0,
  /** Of the last redraw. */
  lights: undefined as unknown,
  /** What the next error scope reports. */
  error: null as { message: string } | null,
  lose: (_: { message: string }) => {},
  scopes: 0,
  /** Ends each redraw being timed. */
  frames: [] as (() => void)[],
  limit: 1e9,
  capabilities: {} as { gpu?: unknown },
}));
vi.mock('@/nodes/definition/projectDefinition', () => ({ studioCapabilities: card.capabilities }));
vi.mock('@cascade/runtime/draw-gpu', async (original) => {
  const upload = (kind: string) => () => {
    const mesh = { destroy: () => card.live.delete(mesh) };
    card.live.add(mesh);
    card.uploads.push(kind);
    return mesh;
  };
  return {
    ...(await original<object>()),
    createViewRenderer: async () => ({
      uploadFaces: upload('faces'),
      uploadLines: upload('lines'),
      uploadCopies: (pack: { groups: { shape: number }[] }, shapes: { faces?: object; lines?: object }[]) => {
        const made = upload('copies')() as { destroy(): unknown };
        const users = pack.groups.flatMap(({ shape }) => [shapes[shape]!.faces, shapes[shape]!.lines]).filter((mesh) => !!mesh);
        const usable = () => users.every((mesh) => card.live.has(mesh!));
        expect(usable()).toBe(true);
        const { destroy } = made;
        // Its shapes must outlast it.
        return Object.assign(made, { usable, destroy: () => (expect(usable()).toBe(true), destroy()) });
      },
      draw: (_: unknown, layers: { faces?: object; lines?: object; copies?: object & { usable(): boolean } }[], _target: unknown, _opacity?: number, lights?: unknown) => {
        card.draws += 1;
        card.lights = lights;
        for (const { faces, lines, copies } of layers) {
          for (const mesh of [faces, lines, copies]) if (mesh) expect(card.live.has(mesh)).toBe(true);
          if (copies) expect(copies.usable()).toBe(true);
        }
      },
      destroy: () => {},
    }),
  };
});

function device() {
  return {
    queue: { onSubmittedWorkDone: () => new Promise<void>((resolve) => void card.frames.push(resolve)) },
    limits: { maxStorageBufferBindingSize: card.limit, maxBufferSize: card.limit },
    lost: new Promise((resolve) => (card.lose = resolve)),
    pushErrorScope: () => void (card.scopes += 1),
    popErrorScope: async () => {
      card.scopes -= 1;
      const { error } = card;
      card.error = null;
      return error;
    },
  };
}

/** Triangles side by side, each pair sharing an edge so that they are a surface. */
function sheet(quads = 1): Geometry {
  const P: number[] = [];
  const corners: number[] = [];
  for (let i = 0; i <= quads; i += 1) P.push(i, 0, 0, i, 1, 0);
  for (let i = 0; i < quads; i += 1) corners.push(i * 2, i * 2 + 2, i * 2 + 1, i * 2 + 1, i * 2 + 2, i * 2 + 3);
  const faces = quads * 2;
  return createGeometry({
    pointCount: P.length / 3,
    point: { P: { storage: 'f32', size: 3, data: Float32Array.from(P) } },
    topology: {
      vertexPoints: Int32Array.from(corners),
      offsets: Int32Array.from({ length: faces + 1 }, (_, i) => i * 3),
      kinds: new Uint8Array(faces),
      closed: new Uint8Array(faces).fill(1),
    },
  });
}

const camera = (resolution: [number, number] = [300, 200]) => ({ resolution }) as unknown as Camera;
const style = (red = 1) => ({ stroke: [red, 1, 1, 1] as const, strokeWidth: 1, pointRadius: 1.5, drawPoints: true });
const context = { configure: vi.fn(), unconfigure: vi.fn(), getCurrentTexture: () => ({}) };
const settle = () => new Promise((resolve) => setTimeout(resolve));

describe('the 3D view on the graphics card', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const redraw = vi.fn();
  let canvas: HTMLCanvasElement;

  /** A page of its own each time, for a failure lasts as long as the page. */
  async function load() {
    vi.resetModules();
    return import('@/editor/viewport/gpu/viewGpu');
  }
  async function open(): Promise<ViewGpu> {
    return (await (await load()).createViewGpu(canvas, redraw))!;
  }

  beforeEach(() => {
    card.live.clear();
    Object.assign(card, { frames: [], uploads: [], draws: 0, error: null, scopes: 0, limit: 1e9 });
    card.capabilities.gpu = { ensure: async () => {}, device: device() };
    vi.stubGlobal('navigator', { gpu: { getPreferredCanvasFormat: () => 'bgra8unorm' } });
    history.replaceState(null, '', '?gpuView=1');
    canvas = document.createElement('canvas');
    canvas.getContext = (() => context) as never;
    warn.mockClear();
    redraw.mockClear();
    context.unconfigure.mockClear();
  });

  it('uploads once, and nothing when only the camera moves', async () => {
    const view = await open();
    const scene = { grid: lineShape(), layers: [sheet()], style: style(), version: 1 };
    expect(view.draw({ ...scene, camera: camera() })).toBe(true);
    expect(card.uploads).toEqual(['lines', 'faces']);
    for (let i = 0; i < 5; i += 1) expect(view.draw({ ...scene, camera: camera() })).toBe(true);
    expect(card.uploads.length).toBe(2);
    expect(card.draws).toBe(6);
    expect([canvas.width, canvas.height]).toEqual([300, 200]);
    expect(card.scopes).toBe(0);
  });

  it('packs lines again for another stroke, and the grid only when it is another', async () => {
    const view = await open();
    const [grid, line, solid] = [lineShape(), lineShape(2), sheet()];
    const layers = [solid, line];
    view.draw({ camera: camera(), grid, layers, style: style(), version: 1 });
    card.uploads.length = 0;
    view.draw({ camera: camera(), grid: lineShape(3), layers, style: style(), version: 1 });
    expect(card.uploads).toEqual(['lines']);
    card.uploads.length = 0;
    view.draw({ camera: camera(), grid, layers, style: style(0), version: 1 });
    expect(card.uploads).toEqual(['lines', 'lines']);
    expect(card.live.size).toBe(3);
  });

  it('drops what a scene no longer holds, and makes a cooked geometry again', async () => {
    const view = await open();
    const [first, second] = [sheet(), sheet(2)];
    const draw = (layers: Geometry[], version: number) => view.draw({ camera: camera(), layers, style: style(), version });
    draw([first, second], 1);
    expect(card.live.size).toBe(2);
    draw([second], 1);
    expect(card.live.size).toBe(1);
    expect(card.uploads.length).toBe(2);
    draw([second], 2);
    expect(card.uploads.length).toBe(3);
    expect(card.live.size).toBe(1);
    view.destroy();
    expect(card.live.size).toBe(0);
    expect(context.unconfigure).toHaveBeenCalled();
  });

  it('leaves lines, flat scenes and copies of lines to software, and keeps nothing of them', async () => {
    const view = await open();
    const draw = (...layers: Geometry[]) => view.draw({ camera: camera(), layers, style: style(), version: 1 });
    expect(draw(sheet())).toBe(true);
    expect(draw(lineShape())).toBe(false);
    expect(card.live.size).toBe(0);
    draw(sheet());
    expect(draw(packedGeometry())).toBe(false);
    expect(card.live.size).toBe(0);
    expect(draw(sheet(), packedGeometry())).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it('uploads a shape once for all that use it, and frees it with the last of them', async () => {
    const view = await open();
    const shape = sheet();
    const [first, second] = [packedGeometry({ shapes: [shape] }), packedGeometry({ shapes: [shape, sheet(2)], shape: [0, 1] })];
    const draw = (layers: Geometry[], version = 1, red = 1) => view.draw({ camera: camera(), layers, style: style(red), version });
    expect(draw([first, second])).toBe(true);
    expect(card.uploads).toEqual(['faces', 'faces', 'copies', 'copies']);
    card.uploads.length = 0;
    for (let i = 0; i < 3; i += 1) draw([first, second]);
    expect(card.uploads).toEqual([]);
    draw([first]);
    expect(card.live.size).toBe(2);
    draw([packedGeometry({ shapes: [shape], shape: [0] })]);
    expect(card.uploads).toEqual(['copies']);
    expect(card.live.size).toBe(2);
    draw([first], 2);
    expect(card.uploads).toEqual(['copies', 'faces', 'copies']);
    draw([first], 2, 0);
    expect(card.uploads.length).toBe(5);
    expect(card.live.size).toBe(2);
    draw([sheet()], 2);
    expect(card.live.size).toBe(1);
    view.destroy();
    expect(card.live.size).toBe(0);
  });

  it('draws what stands beside the copies, and their points alone when they are to be dots', async () => {
    const view = await open();
    const geometry = packedGeometry({ shapes: [sheet()], line: true });
    const scene = { camera: camera(), layers: [geometry], style: style(), version: 1 };
    view.draw(scene);
    expect(card.uploads).toEqual(['faces', 'lines', 'copies']);
    card.uploads.length = 0;
    expect(view.draw({ ...scene, dots: true })).toBe(true);
    expect(card.uploads).toEqual(['lines']);
    expect(card.live.size).toBe(1);
    view.draw(scene);
    expect(card.live.size).toBe(3);
  });

  it('lowers its limit when three redraws running are slow, and asks for another', async () => {
    const view = await open();
    let now = 1000;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const scene = { camera: camera(), layers: [packedGeometry({ shapes: [sheet()] })], style: style(), faces: 400_000_000, version: 1 };
    const redraws = async (...times: number[]) => {
      for (const ms of times) {
        view.draw(scene);
        now += ms;
        card.frames.splice(0).forEach((end) => end());
        await settle();
      }
    };
    await redraws(5000, 400, 90, 400, 90, 400);
    expect(view.faceLimit()).toBe(Infinity);
    await redraws(320, 400);
    expect(view.faceLimit()).toBe(100_000_000);
    expect(redraw).toHaveBeenCalledTimes(1);
    clock.mockRestore();
  });

  it('gives software copies whose places are over the limit', async () => {
    card.limit = 1000;
    card.capabilities.gpu = { ensure: async () => {}, device: device() };
    const view = await open();
    const draw = (count: number) =>
      view.draw({ camera: camera(), layers: [packedGeometry({ shapes: [sheet()], shape: new Array<number>(count).fill(0) })], style: style(), version: 1 });
    expect(draw(15)).toBe(true);
    expect(draw(16)).toBe(false);
    expect(card.live.size).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it('gives software a scene with a geometry over the limit, and draws the next', async () => {
    card.limit = 1000;
    card.capabilities.gpu = { ensure: async () => {}, device: device() };
    const view = await open();
    const [small, large] = [sheet(), sheet(200)];
    const draw = (...layers: Geometry[]) => view.draw({ camera: camera(), layers, style: style(), version: 1 });
    expect(draw(small, large)).toBe(false);
    expect(card.live.size).toBe(0);
    expect(draw(small)).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['a validation or memory error', () => void (card.error = { message: 'out of memory' })],
    ['a lost device', () => card.lose({ message: 'gone' })],
  ])('goes back to software for good after %s, with one warning', async (_, breakIt) => {
    const module = await load();
    const view = (await module.createViewGpu(canvas, redraw))!;
    const scene = { camera: camera(), layers: [sheet()], style: style(), version: 1 };
    breakIt();
    view.draw(scene);
    await settle();
    expect(redraw).toHaveBeenCalled();
    expect(view.draw(scene)).toBe(false);
    expect(card.live.size).toBe(0);
    card.lose({ message: 'again' });
    await settle();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(await module.createViewGpu(canvas, redraw)).toBeUndefined();
  });

  it('is not made without WebGPU or an adapter, with one warning, nor when it is turned off, with none', async () => {
    delete card.capabilities.gpu;
    const module = await load();
    expect(await module.createViewGpu(canvas, redraw)).toBeUndefined();
    expect(await module.createViewGpu(canvas, redraw)).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    card.capabilities.gpu = { ensure: () => Promise.reject(new Error('No adapter')) };
    expect(await open()).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
    history.replaceState(null, '', '?gpuView=0');
    expect(await open()).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('draws with the lights of the scene, and uploads nothing when only they change', async () => {
    const view = await open();
    const scene = { camera: camera(), layers: [sheet()], style: style(), version: 1 };
    const lights: Light[] = [{ ...LIGHT_DEFAULTS, translate: [0, 0, 3] }];
    expect(view.draw({ ...scene, lights })).toBe(true);
    expect(card.lights).toBe(lights);
    expect(view.draw({ ...scene, lights: [...lights, LIGHT_DEFAULTS] })).toBe(true);
    expect(card.lights).toHaveLength(2);
    expect(view.draw(scene)).toBe(true);
    expect(card.lights).toEqual([]);
    expect(card.uploads).toEqual(['faces']);
  });

  it('refuses more lights than a picture can have, and keeps the card', async () => {
    const view = await open();
    const scene = { camera: camera(), layers: [sheet()], style: style(), version: 1 };
    const lights = (count: number) => new Array<Light>(count).fill(LIGHT_DEFAULTS);
    expect(() => view.draw({ ...scene, lights: lights(33) })).toThrow(/at most 32 lights; this one has 33/);
    expect(card.scopes).toBe(0);
    expect(warn).not.toHaveBeenCalled();
    expect(view.draw({ ...scene, lights: lights(32) })).toBe(true);
  });

  it('lets a fault of the geometry through, for the view to say', async () => {
    const view = await open();
    const bad = { ...sheet(), primitive: { Cd: { storage: 'f32', size: 3, data: new Float32Array(6) } } } as Geometry;
    expect(() => view.draw({ camera: camera(), layers: [bad], style: style(), version: 1 })).toThrow(/Cd/);
    expect(card.scopes).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });
});
