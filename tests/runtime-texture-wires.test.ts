/** Texture wires in the runtime, on a fake device: who cooks, what is passed, what is recycled. */
import { describe, expect, it, vi } from 'vitest';
import type { NodeDefinition, TextureHandle } from '@cascade/contracts';
import { createGpuHost } from '../packages/runtime/src/gpu.js';
import { createNodeRuntimeHost } from '../packages/runtime/src/node.js';
import { createRuntime } from '../packages/runtime/src/runtime.js';
import { holdTexture, textureAlive, TextureStore, type RuntimeTextureStore } from '../packages/runtime/src/textures.js';

const texture = { kind: 'data', type: 'texture' } as const;
const maker = {
  apiVersion: 1, runsOn: 'portable', capabilities: ['gpu'], outputs: { color: texture },
  props: { skip: { type: 'bool', default: false } },
} as const satisfies NodeDefinition;
const filter = {
  apiVersion: 1, runsOn: 'portable', capabilities: ['gpu'], inputs: { source: texture }, outputs: { color: texture },
  props: { gain: { type: 'float', default: 1 } },
} as const satisfies NodeDefinition;

function fakeGpu() {
  const destroy = vi.fn();
  const device = { lost: new Promise(() => {}), createTexture: vi.fn(() => ({ destroy: () => destroy() })), destroy: vi.fn() };
  return { device, destroyed: () => destroy.mock.calls.length };
}

async function load(options: { bypass?: boolean; raw?: boolean; textures?: RuntimeTextureStore; gpu?: ReturnType<typeof fakeGpu> } = {}) {
  const cooks: string[] = [];
  const seen: Record<string, unknown> = {};
  const { device } = options.gpu ?? fakeGpu();
  const { createTexture } = device;
  const execute = async (context: any) => {
    cooks.push(context.nodeId);
    seen[context.nodeId] = context.inputs.source;
    if (context.props.skip) return;
    const made = context.capabilities.gpu.outputTexture('color', { width: 8, height: 4 });
    context.outputs.color.set(options.raw ? made.texture : made);
  };
  const runtime = createRuntime({
    ...(options.textures ? { textures: options.textures } : {}),
    host: createNodeRuntimeHost({
      gpu: createGpuHost({ acquire: async () => ({ device, info: {}, limits: {} }) as never }),
      modules: { resolve: async () => null },
    }),
    nodes: [
      { kind: 'definition-v1', moduleId: 'project.Maker', definition: maker, loadExecute: async () => execute },
      { kind: 'definition-v1', moduleId: 'project.Filter', definition: filter, loadExecute: async () => execute },
    ] as never,
  });
  const wire = (from: string, to: string) => ({ source: { nodeId: from, outputName: 'color' }, target: { nodeId: to, inputName: 'source' } });
  const graph = await runtime.load({
    version: 1,
    nodes: [
      { id: 'a', module: 'project.Maker' },
      { id: 'b', module: 'project.Filter', ...(options.bypass ? { bypass: true } : {}) },
      { id: 'c', module: 'project.Filter' },
    ],
    connections: [wire('a', 'b'), wire('b', 'c')],
  } as never);
  const out = (id: string) => graph.getOutput(id, 'color') as TextureHandle | undefined;
  return { graph, cooks, seen, out, createTexture };
}

/** A host with nodes of its own: it keeps `kept`, and knows the run's nodes as its own objects. */
function hostStore() {
  const kept = new Set<unknown>();
  const own = new Map(['a', 'b', 'c'].map((id) => [id, { id }]));
  const store = new TextureStore({ roots: () => kept, has: (node) => [...own.values()].includes(node as { id: string }) });
  const textures: RuntimeTextureStore = {
    begin: (id, label, gpu, inputs) => store.begin(own.get(id), label, gpu, inputs),
    addRoots: (roots) => store.addRoots(roots),
  };
  return { kept, store, textures };
}

describe('texture wires in the runtime', () => {
  it('hands the live texture to the next node', async () => {
    const { graph, seen, out } = await load();
    const result = await graph.run();
    expect(result.diagnostics).toEqual([]);
    expect(seen.b).toBe(out('a'));
    expect(textureAlive(out('a')!)).toBe(true);
  });

  it('cooks only the changed node on a reuse run, and its input survives', async () => {
    const { graph, cooks, seen, out } = await load();
    await graph.run();
    const before = out('b');
    cooks.length = 0;
    await graph.setProp('c', 'gain', 2);
    await graph.run({ reuse: true });
    expect(cooks).toEqual(['c']);
    expect(seen.c).toBe(before);
    expect(textureAlive(before!)).toBe(true);
  });

  it('clears a texture output the cook did not set', async () => {
    const { graph, seen, out } = await load();
    await graph.run();
    await graph.setProp('a', 'skip', true);
    await graph.run();
    expect(out('a')).toBeUndefined();
    expect(seen.b).toBeUndefined();
  });

  it('passes the input through a bypassed node without cooking it', async () => {
    const { graph, cooks, seen, out } = await load({ bypass: true });
    await graph.run();
    expect(cooks).toEqual(['a', 'c']);
    expect(seen.c).toBe(out('a'));
  });

  it('refuses a raw GPUTexture, and frees everything with the graph', async () => {
    const raw = await load({ raw: true });
    expect((await raw.graph.run()).diagnostics[0]?.message).toContain('outputTexture');
    const { graph, out } = await load();
    await graph.run();
    const last = out('c')!;
    await graph.dispose();
    expect(textureAlive(last)).toBe(false);
  });

  it('leaves a returned texture alive after dispose when the host supplies the store', async () => {
    const { kept, store, textures } = hostStore();
    const { graph, out } = await load({ textures });
    expect((await graph.run()).diagnostics).toEqual([]);
    const [inner, last] = [out('a')!, out('c')!];
    // Nothing in the host reaches them yet: the open graph keeps them.
    store.collect();
    expect([textureAlive(inner), textureAlive(last)]).toEqual([true, true]);
    kept.add(last);
    await graph.dispose();
    expect([textureAlive(inner), textureAlive(last)]).toEqual([false, true]);
    kept.clear();
    store.collect();
    expect(textureAlive(last)).toBe(false);
  });

  it('carries a held texture over the gap between dispose and the host keeping it', async () => {
    const { store, textures } = hostStore();
    const { graph, out } = await load({ textures });
    await graph.run();
    const last = out('c')!;
    const release = holdTexture(last);
    await graph.dispose();
    store.collect();
    expect(textureAlive(last)).toBe(true);
    release();
    store.collect();
    expect(textureAlive(last)).toBe(false);
  });

  it('recycles across graphs that share a supplied store', async () => {
    const { kept, store, textures } = hostStore();
    const gpu = fakeGpu();
    const made: number[] = [];
    for (let run = 0; run < 4; run++) {
      const { graph, out } = await load({ textures, gpu });
      await graph.run();
      kept.clear();
      kept.add(out('c'));
      await graph.dispose();
      made.push(gpu.device.createTexture.mock.calls.length);
    }
    // Without the shared store every run would make its three textures again.
    expect(made[3]).toBeLessThan(12);
    store.dispose();
    kept.clear();
    store.collect();
    expect(gpu.destroyed()).toBe(made[3]);
  });

  it('keeps every piece\'s texture until a For Each has published them', async () => {
    const { device, destroyed } = fakeGpu();
    const box = {
      apiVersion: 1, runsOn: 'portable', capabilities: ['gpu'], container: 'foreach',
      outputs: { all: { kind: 'data', type: 'any' }, color: texture },
    } as unknown as NodeDefinition;
    const make = async (context: any) => context.outputs.color.set(context.capabilities.gpu.outputTexture('color', { width: 8, height: 4 }));
    const runtime = createRuntime({
      host: createNodeRuntimeHost({
        gpu: createGpuHost({ acquire: async () => ({ device, info: {}, limits: {} }) as never }),
        modules: { resolve: async () => null },
      }),
      nodes: [
        { kind: 'definition-v1', moduleId: 'project.Maker', definition: maker, loadExecute: async () => make },
        { kind: 'definition-v1', moduleId: 'project.Box', definition: box, loadExecute: async () => async (context: any) => {
          context.outputs.all.set(await context.each([0, 1, 2]));
          // The merge makes one of its own, which must not take a piece's.
          await make(context);
        } },
      ] as never,
    });
    const graph = await runtime.load({
      version: '0.2',
      nodes: [
        { id: 'box', module: 'project.Box' },
        { id: 'made', module: 'project.Maker', parent: 'box' },
        { id: 'out', module: 'cascade.core.Output', parent: 'box', props: { outputIndex: 0 } },
      ],
      connections: [[['made', 0, 'color'], ['out', 0, 'input']]],
    } as never);
    for (let run = 0; run < 2; run++) {
      expect((await graph.run()).diagnostics).toEqual([]);
      const all = graph.getOutput('box', 'all') as TextureHandle[];
      expect(all.map(textureAlive)).toEqual([true, true, true]);
      expect(new Set([...all, graph.getOutput('box', 'color') as TextureHandle].map((handle) => handle.texture)).size).toBe(4);
    }
    await graph.dispose();
    expect(destroyed()).toBe(device.createTexture.mock.calls.length);
  });
});
