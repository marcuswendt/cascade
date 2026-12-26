// @vitest-environment jsdom
/**
 * The player's pictures on the graphics card: which scenes go there, what
 * happens when it fails, and that an animation's frames neither overlap nor
 * arrive out of order. The card's drawing is stood in for; its picture is
 * compared in `viewport-gpu-render.test.ts`.
 */
import { createCanvas, type Canvas } from '@napi-rs/canvas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sceneFromGeometry, type NodeDefinition } from '../packages/contracts/src/index.js';
import { boxGeometry } from '../packages/runtime/src/geometry/solids.js';
import { createGpuHost } from '../packages/runtime/src/gpu.js';
import type { DefinitionNodeRegistration } from '../packages/runtime/src/types.js';
import { startPlayer } from '../src/player/app.js';
import { SceneCanvases } from '../src/player/sceneCanvas.js';
import { lineShape } from './packed-fixture';

const card = vi.hoisted(() => ({ draw: undefined as unknown as (size: readonly [number, number]) => Promise<unknown> }));
vi.mock('../packages/runtime/src/geometry/gpu/index.js', async (original) => ({
  ...(await original<object>()),
  drawOnCard: (_gpu: unknown, _geometry: unknown, options: { size: readonly [number, number] }) => card.draw(options.size),
}));

const acquire = vi.fn();
const device = { destroy() {}, lost: new Promise(() => {}), limits: {} } as unknown as GPUDevice;
const gpuHost = () => createGpuHost({ acquire });

/** What the card gives back, told apart from software's by a mark. */
function cardPicture(mark = 'card'): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.dataset.drew = mark;
  return canvas;
}
const drew = (canvas: HTMLCanvasElement) => canvas.dataset.drew ?? 'software';

const backing = new WeakMap<HTMLCanvasElement, Canvas>();
let time = 0;
beforeEach(() => {
  time = 0;
  acquire.mockReset().mockResolvedValue({ device, limits: {} });
  card.draw = vi.fn(async () => cardPicture());
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    let real = backing.get(this);
    if (!real || real.width !== this.width || real.height !== this.height) backing.set(this, (real = createCanvas(this.width, this.height)));
    return real.getContext('2d') as never;
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const solid = () => sceneFromGeometry(boxGeometry());
const draw = (scenes: SceneCanvases, scene = solid()) => scenes.draw(document, scene, 32, 32).then(drew);

describe('a scene drawn for the player', () => {
  it('uses the card for shaded scenes, and never starts it for lines', async () => {
    const scenes = new SceneCanvases(gpuHost());
    expect(await draw(scenes, sceneFromGeometry(lineShape()))).toBe('software');
    expect(acquire).not.toHaveBeenCalled();
    expect(await draw(scenes)).toBe('card');
  });

  it('is drawn in software without a gpu', async () => {
    expect(await draw(new SceneCanvases(undefined))).toBe('software');
    expect(card.draw).not.toHaveBeenCalled();
  });

  it.each(['no adapter', 'a card that fails'])('falls back with %s, and asks again only after a growing wait', async (what) => {
    vi.spyOn(performance, 'now').mockImplementation(() => time);
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fail = async () => { throw new Error('refused'); };
    const asked = what === 'no adapter' ? acquire.mockImplementation(fail) : (card.draw = vi.fn(fail));
    const scenes = new SceneCanvases(gpuHost());
    for (const [at, times] of [[0, 1], [16, 1], [999, 1], [1_000, 2], [2_999, 2], [3_000, 3]] as const) {
      time = at;
      expect(await draw(scenes)).toBe('software');
      expect(asked, `at ${at} ms`).toHaveBeenCalledTimes(times);
    }
    // A machine with no card is ordinary; a card that fails is said once.
    expect(warned).toHaveBeenCalledTimes(what === 'no adapter' ? 0 : 1);

    asked.mockReset();
    if (what === 'no adapter') acquire.mockResolvedValue({ device, limits: {} });
    else card.draw = vi.fn(async () => cardPicture());
    time = 10_000;
    expect(await draw(scenes)).toBe('card');
  });

  it('waits for the one before it', async () => {
    const waiting: (() => void)[] = [];
    let running = 0;
    card.draw = async ([width]) => {
      expect(++running).toBe(1);
      await new Promise<void>((done) => waiting.push(done));
      running -= 1;
      return cardPicture(String(width));
    };
    const scenes = new SceneCanvases(gpuHost());
    const order: string[] = [];
    const all = [1, 2, 3].map((width) => scenes.draw(document, solid(), width, 8).then((canvas) => order.push(drew(canvas))));
    for (let done = 0; done < 3; done += 1) {
      await vi.waitFor(() => expect(waiting).toHaveLength(done + 1));
      waiting[done]!();
    }
    await Promise.all(all);
    expect(order).toEqual(['1', '2', '3']);
  });
});

describe('the player with a card', () => {
  const definition = {
    apiVersion: 1,
    runsOn: 'portable',
    props: { frame: { type: 'float', default: 0, expression: '$F' } },
    outputs: { geometry: { kind: 'data', type: 'any' } },
  } as const satisfies NodeDefinition;
  const cooked: number[] = [];
  const registration = {
    kind: 'definition-v1',
    moduleId: 'project.Solid',
    definition,
    loadExecute: async () => async (context) => {
      cooked.push(context.props.frame);
      context.outputs.geometry.set(boxGeometry());
    },
  } satisfies DefinitionNodeRegistration<typeof definition>;
  const graph = { version: '0.2', nodes: [{ id: 'solid', module: registration.moduleId }], connections: [] } as never;

  it('shows frames in order, one at a time, while it plays and is sought', async () => {
    vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => ({ limits: {}, features: new Set(), requestDevice: async () => device }) } });
    cooked.length = 0;
    let running = 0;
    let slow = 12;
    card.draw = async () => {
      const mark = String(cooked[cooked.length - 1]);
      expect(++running).toBe(1);
      // Each picture is quicker than the one before, so one let loose would overtake.
      await new Promise((done) => setTimeout(done, (slow = Math.max(1, slow - 2))));
      running -= 1;
      return cardPicture(mark);
    };
    const root = document.createElement('main');
    const player = await startPlayer({ document: graph, registrations: [registration], assets: {}, root });
    const shown = () => root.querySelector<HTMLCanvasElement>('[data-cascade-output] canvas')!.dataset.drew;
    try {
      expect(shown()).toBe('1');
      const frames: number[] = [];
      player.subscribe((event) => {
        if (event.type !== 'frame') return;
        frames.push(event.frame);
        expect(shown()).toBe(String(cooked[cooked.length - 1]));
      });
      player.play();
      await vi.waitFor(() => expect(frames.length).toBeGreaterThan(5));
      player.pause();
      const settled = player.seek(500);
      await Promise.all([settled, player.seek(501), player.seek(502)]);
      expect(frames).toEqual([...frames].sort((a, b) => a - b));
      expect(shown()).toBe('502');
    } finally { await player.dispose(); }
  });
});
