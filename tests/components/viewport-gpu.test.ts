// @vitest-environment jsdom
/** Which of its two canvases the 3D view draws on, and what each shows meanwhile. */
import { render, waitFor } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Geometry, Light } from '../../packages/contracts/src/index';
import { createGeometry, LIGHT_DEFAULTS } from '../../packages/contracts/src/index';
import SceneViewport from '@/editor/viewport/SceneViewport.svelte';
import { lineShape, packedGeometry } from '../packed-fixture';

const seen = vi.hoisted(() => ({
  software: [] as Geometry[][],
  card: [] as { grid?: Geometry; layers: readonly Geometry[]; lights?: readonly Light[]; dots?: boolean }[],
  destroyed: 0,
  answer: true,
  limit: Infinity,
  redraw: () => {},
  /** Hands the view its card, or none. */
  arrive: (_: boolean) => {},
}));
vi.mock('@cascade/runtime/render', async (original) => ({
  ...(await original<object>()),
  renderScene: (layers: Geometry[]) => void seen.software.push(layers),
}));
vi.mock('@/editor/viewport/gpu/viewGpu', () => ({
  createViewGpu: (_: HTMLCanvasElement, redraw: () => void) =>
    new Promise((resolve) => {
      seen.redraw = redraw;
      seen.arrive = (works) =>
        resolve(works ? { draw: (scene: (typeof seen.card)[0]) => (seen.card.push(scene), seen.answer), faceLimit: () => seen.limit, destroy: () => (seen.destroyed += 1) } : undefined);
    }),
}));

class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as Record<string, unknown>).ResizeObserver ??= StubResizeObserver;
const cleared = vi.fn();
const context = new Proxy({}, { get: (_, key) => (key === 'clearRect' ? cleared : () => {}), set: () => true });
vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);

/** Triangles that all share two points; `faces` of them. */
function solid(faces = 2): Geometry {
  return createGeometry({
    pointCount: 3,
    point: { P: { storage: 'f32', size: 3, data: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 1) } },
    topology: {
      vertexPoints: Int32Array.from({ length: faces * 3 }, (_, i) => i % 3),
      offsets: Int32Array.from({ length: faces + 1 }, (_, i) => i * 3),
      kinds: new Uint8Array(faces),
      closed: new Uint8Array(faces).fill(1),
    },
  });
}

const show = (value: unknown) => render(SceneViewport, { props: { value } as never });
const under = (view: ReturnType<typeof show>) => view.container.querySelector<HTMLCanvasElement>('canvas.under')!.style.visibility;
const frame = () => new Promise((resolve) => setTimeout(resolve, 60));
const arrived = async (works: boolean) => {
  await frame();
  seen.arrive(works);
  await frame();
};

describe('the 3D view and the graphics card', () => {
  beforeEach(() => {
    Object.assign(seen, { limit: Infinity, software: [], card: [], destroyed: 0, answer: true, arrive: () => {} });
  });

  it('draws in software until the card is ready, then on the card alone', async () => {
    const geometry = solid();
    const view = show(geometry);
    await waitFor(() => expect(seen.software.some((layers) => layers.includes(geometry))).toBe(true));
    expect(under(view)).toBe('hidden');
    await arrived(true);
    expect(under(view)).toBe('visible');
    seen.software.length = 0;
    cleared.mockClear();
    seen.redraw();
    await frame();
    expect(seen.software).toEqual([]);
    expect(cleared).toHaveBeenCalled();
    view.unmount();
    expect(seen.destroyed).toBe(1);
  });

  it('hands over the same grid while the camera moves', async () => {
    const view = show(solid());
    await arrived(true);
    const canvas = view.container.querySelector('canvas:not(.under)')!;
    const before = seen.card.length;
    for (let i = 0; i < 3; i += 1) {
      canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 1, bubbles: true, cancelable: true }));
      await frame();
    }
    expect(seen.card.length).toBeGreaterThan(before);
    expect(new Set(seen.card.map((scene) => scene.grid)).size).toBe(1);
    expect(seen.card[0]!.grid).toBeDefined();
  });

  it('hides the card canvas for a scene that is software to draw, and shows it again', async () => {
    const view = show(solid());
    await arrived(true);
    const calls = seen.card.length;
    seen.answer = false;
    await view.rerender({ value: packedGeometry(), version: 1 } as never);
    await frame();
    expect(under(view)).toBe('hidden');
    expect(seen.card.length).toBeGreaterThan(calls);
    await view.rerender({ value: lineShape(), version: 2 } as never);
    await frame();
    expect(under(view)).toBe('hidden');
    seen.answer = true;
    await view.rerender({ value: solid(), version: 3 } as never);
    await frame();
    expect(under(view)).toBe('visible');
  });

  it('asks the card for copies of a solid shape whole, where software had boxes, and says what was drawn', async () => {
    const many = (count: number) => packedGeometry({ shapes: [solid(100)], shape: new Array<number>(count).fill(0) });
    const geometry = many(20_000);
    const view = show(geometry);
    const hud = () => view.container.querySelector('.hud')!.textContent!;
    await waitFor(() => expect(hud()).toContain('shown as boxes'));
    expect(view.queryByRole('status')).toBeNull();
    await arrived(true);
    expect(under(view)).toBe('visible');
    expect(seen.card[seen.card.length - 1]).toMatchObject({ dots: false });
    expect(seen.card[seen.card.length - 1]!.layers[0]).toBe(geometry);
    expect(hud()).not.toContain('shown as');
    seen.answer = false;
    seen.redraw();
    await frame();
    expect(hud()).toContain('shown as boxes');
    seen.answer = true;
    seen.limit = 1_000_000;
    seen.redraw();
    await frame();
    expect(hud()).toContain('shown as boxes');
    seen.limit = Infinity;
    await view.rerender({ value: many(1_000_001), version: 1 } as never);
    await waitFor(() => expect(hud()).toContain('shown as dots'), { timeout: 8000 });
    expect(seen.card[seen.card.length - 1]!.dots).toBe(true);
  }, 20_000);

  it('gives the card what is over the software item limit, and leaves it out again in software', async () => {
    const last = solid();
    const view = show({ kind: 'scene', geometry: [solid(100_001), last], lights: [], camera: null });
    const hud = () => view.container.querySelector('.hud')!.textContent!;
    await waitFor(() => expect(hud()).toContain('2 not drawn'));
    await arrived(true);
    expect(seen.card[seen.card.length - 1]!.layers).toContain(last);
    expect(hud()).not.toContain('not drawn');
    seen.answer = false;
    seen.redraw();
    await frame();
    expect(hud()).toContain('2 not drawn');
  });

  it('gives the card the lights of the scene, and says where faces are drawn without them', async () => {
    const lights = [LIGHT_DEFAULTS];
    const scene = (geometry: Geometry, lit = lights) => ({ kind: 'scene', geometry: [geometry], lights: lit, camera: null });
    const view = show(scene(solid()));
    const said = () => view.container.querySelector('.hud')!.textContent!.includes('lights need the graphics card');
    await frame();
    expect(said()).toBe(false);
    await arrived(true);
    expect(seen.card[seen.card.length - 1]!.lights).toEqual(lights);
    expect(said()).toBe(false);
    seen.answer = false;
    seen.redraw();
    await waitFor(() => expect(said()).toBe(true));
    await view.rerender({ value: scene(lineShape()), version: 1 } as never);
    await waitFor(() => expect(said()).toBe(false));
    await view.rerender({ value: scene(packedGeometry({ shapes: [solid()], shape: [0, 0] })), version: 2 } as never);
    await waitFor(() => expect(said()).toBe(true));
    await view.rerender({ value: scene(solid(), []), version: 3 } as never);
    await waitFor(() => expect(said()).toBe(false));
    seen.answer = true;
    await view.rerender({ value: scene(solid()), version: 4 } as never);
    await frame();
    expect(said()).toBe(false);
  });

  it('says that lights need the graphics card where there is none', async () => {
    const view = show({ kind: 'scene', geometry: [solid()], lights: [LIGHT_DEFAULTS], camera: null });
    await arrived(false);
    await waitFor(() => expect(view.container.querySelector('.hud')!.textContent).toContain('lights need the graphics card'));
  });

  it('shows the grid and says so while a scene too large for software waits, then draws it either way', async () => {
    const large = solid(1_500_001);
    const view = show(large);
    await frame();
    await waitFor(() => expect(view.getByRole('status').textContent).toContain('Preparing'));
    expect(seen.software.some((layers) => layers.includes(large))).toBe(false);
    expect(seen.software[seen.software.length - 1]!.length).toBe(1);
    await arrived(false);
    expect(view.queryByRole('status')).toBeNull();
    expect(seen.software[seen.software.length - 1]).toContain(large);
    expect(under(view)).toBe('hidden');
  }, 20_000);
});
