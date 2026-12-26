// @vitest-environment jsdom
import { render, waitFor } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Geometry } from '../../packages/contracts/src/index';
import { createVolume } from '../../packages/contracts/src/index';
import SceneViewport from '@/editor/viewport/SceneViewport.svelte';
import { lineShape, packedGeometry } from '../packed-fixture';

/** Every call of the renderer, and the error its next ones throw for a geometry. */
const renderer = vi.hoisted(() => ({
  calls: [] as { layers: Geometry[]; copies: unknown }[],
  error: undefined as string | undefined,
}));
vi.mock('@cascade/runtime/render', async (original) => ({
  ...(await original<object>()),
  renderScene: (layers: Geometry[], options: { copies?: unknown }) => {
    renderer.calls.push({ layers, copies: options.copies });
    if (renderer.error && layers.some((layer) => layer.pointCount > 0 && layer.primitiveCount === 3)) throw new Error(renderer.error);
  },
}));

class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as Record<string, unknown>).ResizeObserver ??= StubResizeObserver;
const context = new Proxy({}, { get: (_, key) => (key === 'canvas' ? null : () => {}), set: () => true });
vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);

const smoke = () => createVolume({ name: 'smoke', class: 'density', size: [2, 3, 4], origin: [0, 0, 0], voxelSize: 1, data: new Float32Array(24) });
const show = (value: unknown) => render(SceneViewport, { props: { value, showGrid: false } as never });
const hud = (view: ReturnType<typeof show>) => view.container.querySelector('.hud')!.textContent!;
const drawnCopies = () => renderer.calls.filter((call) => call.copies);

describe('the 3D view and packed copies', () => {
  beforeEach(() => {
    renderer.calls.length = 0;
    renderer.error = undefined;
  });

  it('leaves copies out until the drawing module has arrived, then asks for them whole', async () => {
    const view = show(packedGeometry());
    await waitFor(() => expect(drawnCopies().length).toBeGreaterThan(0));
    for (const call of renderer.calls) if (!call.copies) expect(call.layers.some((layer) => layer.packed)).toBe(false);
    expect(drawnCopies()[drawnCopies().length - 1]!.layers[0]!.packed!.shape.length).toBe(3);
    expect(hud(view)).toContain('3 packed copies of 1 shape');
    expect(hud(view)).not.toContain('not drawn');
    expect(hud(view)).not.toContain('primitives');
    expect(view.container.querySelector('.message')).toBeNull();
  });

  it('keeps the centred message for volumes only', () => {
    const view = show(packedGeometry({ volumes: [smoke()] }));
    expect(view.container.querySelector('.message')).toBeNull();
    expect(hud(view)).toContain('volume smoke 2×3×4, not drawn yet');
  });

  it('says boxes, then dots, with the numbers, and drops the module copies for dots', async () => {
    const many = (count: number) => packedGeometry({ shapes: [sheet()], shape: new Array<number>(count).fill(0) });
    const view = show(many(20_000));
    await waitFor(() => expect(hud(view)).toContain('shown as boxes: 2 million faces is too many to draw here'));
    renderer.calls.length = 0;
    await view.rerender({ value: many(300_000) } as never);
    await waitFor(() => expect(hud(view)).toContain('shown as dots: even as boxes, 300,000 faces is too many'), { timeout: 8000 });
    expect(drawnCopies()).toEqual([]);
  }, 20_000);

  it('counts the copies it leaves out over the item limit', async () => {
    const first = packedGeometry({ shape: new Array<number>(100_000).fill(0) });
    const view = show({ kind: 'scene', geometry: [first, packedGeometry()], lights: [], camera: null });
    await waitFor(() => expect(hud(view)).toContain('3 of them not drawn, over the drawing limit'));
  });

  it('says why the renderer failed, and recovers at the next value', async () => {
    renderer.error = 'Too many faces to draw: 3 of them.';
    const view = show(packedGeometry());
    await waitFor(() => expect(view.getByRole('alert').textContent).toContain(renderer.error!));
    renderer.error = undefined;
    await view.rerender({ value: packedGeometry({ shape: [0, 0] }) } as never);
    await waitFor(() => expect(view.queryByRole('alert')).toBeNull());
    expect(hud(view)).toContain('2 packed copies of 1 shape');
  });
});

/** A shape of 100 faces' worth: one polygon of 400 corners. */
function sheet(): Geometry {
  const line = lineShape();
  return {
    ...line,
    topology: { ...line.topology, vertexPoints: Int32Array.from({ length: 400 }, (_, index) => index % 2), offsets: Int32Array.of(0, 400) },
  };
}
