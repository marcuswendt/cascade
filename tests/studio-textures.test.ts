import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Graph } from '@/nodes/Graph';
import type { Node } from '@/nodes/Node';
import { initializeNodeLibraries } from '@/nodes/initializeLibraries';
import { registerDefinitionNodes } from '@/nodes/definition/DefinitionNode';
import type { NodeDefinition, TextureHandle } from '@cascade/contracts';
import { createGpuHost } from '../packages/runtime/src/gpu';
import { textureAlive } from '../packages/runtime/src/textures';
import type { DefinitionNodeRegistration } from '../packages/runtime/src/types.js';
import { outputTexture } from '../server/src/runtime/gpu';

interface FakeTexture { destroy: ReturnType<typeof vi.fn>; label: string }

/** Devices that record their textures; `lose()` loses the newest. */
const gpu = { devices: 0, made: [] as FakeTexture[], lose: () => {} };
const cooks: Record<string, number> = {};
let during: ((context: any) => unknown) | undefined;

const host = createGpuHost({
  acquire: async () => {
    gpu.devices += 1;
    const lost = new Promise<void>((resolve) => { gpu.lose = resolve; });
    const createTexture = ({ label }: { label: string }) => {
      const texture = { destroy: vi.fn(), label };
      gpu.made.push(texture);
      return texture;
    };
    return { device: { lost, createTexture, destroy: () => {} } as never, limits: {} };
  },
});

const texture = { kind: 'data', type: 'texture' } as const;
const float = (value: number) => ({ kind: 'data', type: 'float', default: value }) as const;

function register(name: string, definition: Omit<NodeDefinition, 'apiVersion' | 'runsOn'>, execute: (context: any) => unknown): DefinitionNodeRegistration {
  return {
    kind: 'definition-v1',
    moduleId: `cascade.textest.${name}`,
    definition: { apiVersion: 1, runsOn: 'portable', ...definition } as NodeDefinition,
    loadExecute: async () => (async (context: any) => {
      cooks[context.nodeId] = (cooks[context.nodeId] ?? 0) + 1;
      await execute(context);
    }) as never,
  };
}

const capabilities = ['gpu'] as const;
registerDefinitionNodes([
  register('Maker', { capabilities, outputs: { color: texture }, props: { size: { type: 'float', default: 8 }, skip: { type: 'float', default: 0 } } }, (context) => {
    if (!context.props.skip) context.outputs.color.set(outputTexture(context, 'color', { width: context.props.size, height: 4 }));
  }),
  register('Middle', {
    capabilities,
    inputs: { other: texture, color: texture, gain: float(3) },
    outputs: { color: texture, extra: texture, gain: { kind: 'data', type: 'float' }, note: { kind: 'data', type: 'string' } },
    props: { gain: float(1) },
  }, async (context) => {
    await during?.(context);
    const { color } = context.inputs;
    if (!color) return;
    context.outputs.color.set(outputTexture(context, 'color', { width: color.width, height: color.height }));
    context.outputs.note.set('cooked');
  }),
  register('Last', { capabilities, inputs: { source: texture }, outputs: { width: { kind: 'data', type: 'float' } } }, (context) => {
    context.outputs.width.set(context.inputs.source?.width ?? -1);
  }),
  register('Raw', { capabilities, outputs: { color: texture } }, (context) => context.outputs.color.set({ width: 1 })),
  register('Pass', { inputs: { value: { kind: 'data', type: 'any' } }, outputs: { value: { kind: 'data', type: 'any' } } }, async (context) => {
    await during?.(context);
    context.outputs.value.set(context.inputs.value);
  }),
  register('Double', { inputs: { value: float(2) }, outputs: { value: { kind: 'data', type: 'float' } } }, (context) => {
    context.outputs.value.set(context.inputs.value * 2);
  }),
], { gpu: host });

const add = (graph: Graph, name: string): Node => graph.addNode(`cascade.textest.${name}`, { x: 0, y: 0 });
const out = (node: Node, name: string) => node.outputs.find((port) => port.name === name)!;
const wire = (graph: Graph, from: Node, output: string, to: Node, input: string) =>
  graph.connect(out(from, output), to.inputs.find((port) => port.name === input)!);
const settle = async (graph: Graph) => {
  await graph.scheduler.flush();
  await new Promise((resolve) => setTimeout(resolve, 5));
  await graph.scheduler.whenIdle();
  await Promise.resolve();
};
const live = () => gpu.made.filter((item) => !item.destroy.mock.calls.length).length;

async function chain() {
  const graph = new Graph();
  const maker = add(graph, 'Maker');
  const middle = add(graph, 'Middle');
  const last = add(graph, 'Last');
  wire(graph, maker, 'color', middle, 'color');
  wire(graph, middle, 'color', last, 'source');
  await settle(graph);
  const counts = () => [maker, middle, last].map((node) => cooks[node.id]);
  return { graph, maker, middle, last, counts };
}

beforeEach(() => {
  gpu.made.length = 0;
  during = undefined;
  for (const id of Object.keys(cooks)) delete cooks[id];
});

describe('texture wires in Studio', () => {
  it('hands a texture from node to node, and an edit downstream leaves the maker alone', async () => {
    const { graph, maker, middle, last, counts } = await chain();
    expect([maker, middle, last].map((node) => node.error)).toEqual([null, null, null]);
    expect(out(last, 'width').value).toBe(8);
    const before = counts();
    const source = out(maker, 'color').value as TextureHandle;

    middle.setParameter('gain', 2);
    await settle(graph);
    expect(counts()).toEqual([before[0], before[1]! + 1, before[2]! + 1]);
    expect(out(maker, 'color').value).toBe(source);
    expect(textureAlive(source)).toBe(true);
  });

  it('recycles one texture over many cooks, and frees the old size without waiting for another cook', async () => {
    const { graph, maker, middle, last } = await chain();
    for (let value = 2; value < 8; value++) {
      middle.setParameter('gain', value);
      await settle(graph);
    }
    expect(gpu.made.length).toBeLessThanOrEqual(4);
    const old = [...gpu.made];
    maker.setParameter('size', 16);
    await settle(graph);
    expect(out(last, 'width').value).toBe(16);
    expect(old.every((item) => item.destroy.mock.calls.length === 1)).toBe(true);
  });

  it('frees everything when its nodes are removed and when the graph closes', async () => {
    const { graph, maker, middle } = await chain();
    graph.removeElement(maker.id);
    await settle(graph);
    expect(out(middle, 'color').value).toBeUndefined();
    graph.removeElement(middle.id);
    expect(live()).toBe(0);

    const second = await chain();
    expect(live()).toBeGreaterThan(0);
    second.graph.closeTextures();
    expect(live()).toBe(0);
    const made = gpu.made.length;
    second.maker.markDirty();
    await settle(second.graph);
    expect(gpu.made.length).toBe(made);
  });

  it('frees a cook the graph closed under, once it ends', async () => {
    const { graph, middle } = await chain();
    let go = () => {};
    let reached = () => {};
    const started = new Promise<void>((resolve) => { reached = resolve; });
    during = () => { reached(); return new Promise<void>((resolve) => { go = resolve; }); };
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    middle.setParameter('gain', 5);
    const run = graph.scheduler.flush();
    await started;
    graph.closeTextures();
    expect(live()).toBeGreaterThan(0); // its input
    during = undefined;
    go();
    await run;
    expect(live()).toBe(0);
    error.mockRestore();
  });

  it.each(['Middle', 'Pass'])('keeps the input of a running %s while its maker cooks again', async (name) => {
    const graph = new Graph();
    const maker = add(graph, 'Maker');
    const reader = add(graph, name);
    wire(graph, maker, 'color', reader, name === 'Pass' ? 'value' : 'color');
    await settle(graph);
    const input = out(maker, 'color').value as TextureHandle;
    const seen: boolean[] = [];
    during = async () => {
      during = undefined;
      for (const size of [9, 10, 11]) {
        maker.setParameter('size', size);
        await maker.execute();
      }
      await Promise.resolve();
      expect(out(maker, 'color').value).not.toBe(input);
      seen.push(textureAlive(input));
    };
    reader.markDirty();
    await settle(graph);
    expect(seen).toEqual([true]);
    expect(textureAlive(input)).toBe(false);
  });

  it('clears a texture output the cook did not set, and refuses anything but a handle', async () => {
    const { graph, maker, last } = await chain();
    maker.setParameter('skip', 1);
    await settle(graph);
    expect(out(maker, 'color').value).toBeUndefined();
    expect(out(last, 'width').value).toBe(-1);

    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const raw = add(graph, 'Raw');
    await settle(graph);
    expect(raw.error?.message).toMatch(/is not a texture from outputTexture/);
    error.mockRestore();
  });

  it('cooks the makers again on a new device after a loss', async () => {
    const { graph, maker, last, counts } = await chain();
    const before = counts();
    const devices = gpu.devices;
    const dead = out(maker, 'color').value as TextureHandle;
    gpu.lose();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(textureAlive(dead)).toBe(false);
    expect(live()).toBe(0);
    await settle(graph);
    expect(gpu.devices).toBe(devices + 1);
    expect(counts()).toEqual(before.map((count) => count! + 1));
    expect(textureAlive(out(maker, 'color').value as TextureHandle)).toBe(true);
    expect(last.error).toBeNull();
  });

  it('retries a cook that failed because the device went', async () => {
    const { graph, middle } = await chain();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    during = () => { during = undefined; gpu.lose(); throw new Error('mapAsync failed: device lost'); };
    middle.setParameter('gain', 9);
    await settle(graph);
    expect(middle.error).toBeNull();
    expect(middle.cookState).toBe('clean');
    expect(textureAlive(out(middle, 'color').value as TextureHandle)).toBe(true);
    error.mockRestore();
  });
});

describe('textures made inside a loop box in Studio', () => {
  beforeAll(async () => { await initializeNodeLibraries(); });

  async function boxed(kind: string, output: string) {
    const graph = new Graph();
    const box = graph.addNode(kind, { x: 0, y: 0 });
    const maker = add(graph, 'Maker');
    const end = graph.addNode('cascade.core.Output', { x: 0, y: 0 });
    for (const node of [maker, end]) graph.reparentElement(node, box);
    const last = add(graph, 'Last');
    wire(graph, maker, 'color', end, 'input');
    wire(graph, box, output, last, 'source');
    await settle(graph);
    return { graph, box, maker, last };
  }

  it('stay valid after the run, recycle over many cooks, and go with the graph', async () => {
    const { graph, box, maker, last } = await boxed('cascade.core.Feedback', 'result');
    const check = () => {
      expect([box.error, maker.error, last.error]).toEqual([null, null, null]);
      const handle = out(box, 'result').value as TextureHandle;
      expect(textureAlive(handle)).toBe(true);
      expect(out(maker, 'color').value).toBe(handle);
      expect(out(last, 'width').value).toBe(maker.evalParm('size'));
    };
    check();
    const made = gpu.made.length;
    for (let turn = 0; turn < 5; turn++) {
      maker.markDirty();
      await settle(graph);
      check();
    }
    expect(gpu.made.length).toBeLessThanOrEqual(made + 1);
    maker.updateProp('size', 16);
    await settle(graph);
    check();

    const devices = gpu.devices;
    gpu.lose();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await settle(graph);
    expect(gpu.devices).toBe(devices + 1);
    check();
    graph.closeTextures();
    await settle(graph);
    expect(live()).toBe(0);
  });
});

describe('bypass in Studio', () => {
  it('passes textures through a node that makes them, and cooks it again when switched back', async () => {
    const { graph, maker, middle, last, counts } = await chain();
    const before = counts();
    const source = out(maker, 'color').value;
    middle.setBypass(true);
    await settle(graph);
    expect(counts()).toEqual([before[0], before[1], before[2]! + 1]);
    expect(out(middle, 'color').value).toBe(source);
    expect(out(middle, 'extra').value).toBe(source); // no input of its name: the first connected one
    expect(out(middle, 'gain').value).toBe(3);
    expect(out(middle, 'note').value).toBeUndefined();

    maker.setParameter('size', 20);
    await settle(graph);
    expect(out(last, 'width').value).toBe(20);
    middle.setBypass(false);
    await settle(graph);
    expect(out(middle, 'color').value).not.toBe(out(maker, 'color').value);
    expect(out(middle, 'note').value).toBe('cooked');
  });

  it('gives undefined when there is no texture to pass', async () => {
    const graph = new Graph();
    const maker = add(graph, 'Maker');
    maker.setBypass(true);
    await settle(graph);
    expect(out(maker, 'color').value).toBeUndefined();
    expect(maker.error).toBeNull();
  });

  it('passes the input through any other node as well, without running it', async () => {
    const graph = new Graph();
    const double = add(graph, 'Double');
    await settle(graph);
    const before = cooks[double.id]!;
    double.setBypass(true);
    await settle(graph);
    expect(cooks[double.id]).toBe(before);
    expect(out(double, 'value').value).toBe(2);
    double.setBypass(false);
    await settle(graph);
    expect(out(double, 'value').value).toBe(4);
  });
});
