// @vitest-environment jsdom
/**
 * `optionalCapabilities: ['gpu']`: a node that uses the graphics card when
 * there is one. No card, or one that does not come up, is never an error, in
 * the runtime or in Studio.
 */
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { validateNodeDefinition, type NodeDefinition, type NodeExecutionContext } from '@cascade/contracts';
import { Graph } from '@/nodes/Graph';
import { registerDefinitionNodes } from '@/nodes/definition/DefinitionNode';
import { initializeNodeLibraries } from '@/nodes/initializeLibraries';
import { extractNodeDefinition } from '../packages/runtime/src/definition/extract.js';
import { createGpuHost, optionalGpu, type GpuHost } from '../packages/runtime/src/gpu.js';
import { createNodeRuntimeHost } from '../packages/runtime/src/node.js';
import { createRuntime } from '../packages/runtime/src/runtime.js';
import type { DefinitionNodeRegistration, RuntimeCacheStore, RuntimeCacheWrite } from '../packages/runtime/src/types.js';

const definition = {
  apiVersion: 1,
  runsOn: 'portable',
  optionalCapabilities: ['gpu'],
  outputs: { drew: { kind: 'data', type: 'string' } },
} as const satisfies NodeDefinition;

const device = { label: 'card', destroy: vi.fn(), lost: new Promise(() => {}) } as unknown as GPUDevice;
/** What each cook was given: the device, or undefined. */
const given: unknown[] = [];

function execute({ capabilities, outputs }: NodeExecutionContext<typeof definition>) {
  given.push(capabilities.gpu?.device);
  outputs.drew.set(capabilities.gpu ? 'card' : 'software');
}

const register = (moduleId: string) => ({
  kind: 'definition-v1', moduleId, definition, loadExecute: async () => execute,
} satisfies DefinitionNodeRegistration<typeof definition>);

const working = () => createGpuHost({ acquire: async () => ({
  device, info: { vendor: 'test', architecture: '', device: '', description: '' }, limits: {},
}) });
const failing = () => createGpuHost({ acquire: async () => { throw new Error('no adapter'); } });

const HOSTS: [string, () => GpuHost | undefined, 'card' | 'software'][] = [
  ['no gpu host', () => undefined, 'software'],
  ['a gpu host whose ensure() throws', failing, 'software'],
  ['a working gpu host', working, 'card'],
];

function memoryStore() {
  const entries = new Map<string, RuntimeCacheWrite>();
  const store: RuntimeCacheStore = {
    digest: async (text) => createHash('sha256').update(text).digest('hex'),
    hashFile: async () => null,
    read: async (nodeId, key) => {
      const entry = entries.get(`${nodeId}/${key}`);
      return entry ? { ...entry, path: key, bytes: 1 } : null;
    },
    write: async (nodeId, key, entry) => {
      entries.set(`${nodeId}/${key}`, entry);
      return { path: key, bytes: 1, created: '' };
    },
  };
  return { entries, store };
}

async function load(gpu: GpuHost | undefined, cache?: RuntimeCacheStore) {
  const runtime = createRuntime({
    host: {
      ...createNodeRuntimeHost({ ...(gpu ? { gpu } : {}), modules: { resolve: async () => null } }),
      ...(cache ? { cache, autoCache: { minMs: 0 } } : {}),
    },
    nodes: [register('project.Draw')],
  });
  const graph = await runtime.load({ version: '0.2', nodes: [{ id: 'draw', module: 'project.Draw' }], connections: [] });
  return { runtime, graph };
}

beforeEach(() => { given.length = 0; });

describe('an optional gpu in the runtime', () => {
  it.each(HOSTS)('with %s: preflight is clean and the node cooks', async (_name, host, drew) => {
    const { runtime, graph } = await load(host());
    expect(graph.preflight()).toEqual([]);
    const run = await graph.run();
    expect(run.diagnostics).toEqual([]);
    expect(run.status).toBe('completed');
    expect(given).toEqual([drew === 'card' ? device : undefined]);
    await runtime.dispose();
  });

  it.each(HOSTS)('with %s: the result is cached automatically', async (_name, host) => {
    const { entries, store } = memoryStore();
    for (let round = 0; round < 2; round++) {
      const { runtime, graph } = await load(host(), store);
      expect((await graph.run()).status).toBe('completed');
      await runtime.dispose();
    }
    expect(entries.size).toBe(1);
    expect(given).toHaveLength(1);
  });

  it('cooks alone', async () => {
    let cooking = 0;
    let most = 0;
    const slow = { ...register('project.Slow'), loadExecute: async () => async () => {
      most = Math.max(most, ++cooking);
      await new Promise((done) => setTimeout(done, 5));
      cooking--;
    } };
    const runtime = createRuntime({
      host: createNodeRuntimeHost({ modules: { resolve: async () => null } }), nodes: [slow], concurrency: 4,
    });
    const nodes = ['a', 'b', 'c'].map((id) => ({ id, module: 'project.Slow' }));
    const graph = await runtime.load({ version: '0.2', nodes, connections: [] });
    await graph.run();
    expect(most).toBe(1);
    await runtime.dispose();
  });
});

describe('an optional gpu in Studio', () => {
  beforeAll(async () => {
    await initializeNodeLibraries();
    for (const [index, [, host]] of HOSTS.entries()) {
      const gpu = host();
      registerDefinitionNodes([register(`cascade.test.OptionalGpu${index}`)], gpu ? { gpu } : {});
    }
  });

  it.each(HOSTS.map(([name, , drew], index) => [name, drew, index] as const))('with %s: the node cooks', async (_name, drew, index) => {
    const graph = new Graph();
    const node = graph.addNode(`cascade.test.OptionalGpu${index}`, { x: 0, y: 0 });
    await graph.execute();
    expect(node.error ?? null).toBeNull();
    expect(node.outputs.find((port) => port.name === 'drew')?.value).toBe(drew);
    expect(given).toEqual([drew === 'card' ? device : undefined]);
  });
});

describe('optionalCapabilities in a definition', () => {
  const codes = (fields: object) => validateNodeDefinition({ apiVersion: 1, runsOn: 'portable', ...fields }).map((item) => item.code);

  it('takes gpu, once, and nothing else', () => {
    expect(codes({ optionalCapabilities: ['gpu'] })).toEqual([]);
    expect(codes({ capabilities: ['assets'], optionalCapabilities: ['gpu'] })).toEqual([]);
    expect(codes({ optionalCapabilities: 'gpu' })).toEqual(['definition/invalid-capabilities']);
    expect(codes({ optionalCapabilities: ['assets'] })).toEqual(['definition/capability-not-optional']);
    expect(codes({ optionalCapabilities: ['gpu', 'gpu'] })).toEqual(['definition/duplicate-capability']);
    expect(codes({ capabilities: ['gpu'], optionalCapabilities: ['gpu'] })).toEqual(['definition/duplicate-capability']);
  });

  it('does not stand in for the gpu that limits and texture ports need', () => {
    expect(codes({ optionalCapabilities: ['gpu'], gpuLimits: { maxBufferSize: 1 } })).toEqual(['definition/gpu-limits-without-gpu']);
    expect(codes({ optionalCapabilities: ['gpu'], outputs: { out: { kind: 'data', type: 'texture' } } })).toEqual(['definition/texture-needs-gpu']);
  });

  it('is read from source without running it', () => {
    const source = "export const definition = { apiVersion: 1, runsOn: 'portable', optionalCapabilities: ['gpu'] } as const;";
    expect(extractNodeDefinition(source, 'node.ts', ts)).toMatchObject({ ok: true, definition: { optionalCapabilities: ['gpu'] } });
  });
});

describe('a gpu host with no device', () => {
  afterEach(() => vi.restoreAllMocks());

  it('is left alone for a while, longer each time it fails', async () => {
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    let asked = 0;
    const host = createGpuHost({ acquire: async () => {
      asked += 1;
      throw new Error('no adapter');
    } });
    const ask = async (at: number) => {
      now = at;
      await optionalGpu(host, 'n');
      return asked;
    };
    expect([await ask(0), await ask(999), await ask(1000), await ask(2999), await ask(3000)]).toEqual([1, 1, 2, 2, 3]);
  });
});
