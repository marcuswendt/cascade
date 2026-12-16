/** Texture wires in the runtime, on a fake device: who cooks, what is passed, what is recycled. */
import { describe, expect, it, vi } from 'vitest';
import type { NodeDefinition, TextureHandle } from '@cascade/contracts';
import { createGpuHost } from '../packages/runtime/src/gpu.js';
import { createNodeRuntimeHost } from '../packages/runtime/src/node.js';
import { createRuntime } from '../packages/runtime/src/runtime.js';
import { textureAlive } from '../packages/runtime/src/textures.js';

const texture = { kind: 'data', type: 'texture' } as const;
const maker = {
  apiVersion: 1, runsOn: 'portable', capabilities: ['gpu'], outputs: { color: texture },
  props: { skip: { type: 'bool', default: false } },
} as const satisfies NodeDefinition;
const filter = {
  apiVersion: 1, runsOn: 'portable', capabilities: ['gpu'], inputs: { source: texture }, outputs: { color: texture },
  props: { gain: { type: 'float', default: 1 } },
} as const satisfies NodeDefinition;

async function load(options: { bypass?: boolean; raw?: boolean } = {}) {
  const cooks: string[] = [];
  const seen: Record<string, unknown> = {};
  const createTexture = vi.fn(() => ({ destroy: vi.fn() }));
  const device = { lost: new Promise(() => {}), createTexture, destroy: vi.fn() };
  const execute = async (context: any) => {
    cooks.push(context.nodeId);
    seen[context.nodeId] = context.inputs.source;
    if (context.props.skip) return;
    const made = context.capabilities.gpu.outputTexture('color', { width: 8, height: 4 });
    context.outputs.color.set(options.raw ? made.texture : made);
  };
  const runtime = createRuntime({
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
});
