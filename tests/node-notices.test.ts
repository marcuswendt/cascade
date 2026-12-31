/**
 * What a node says with `context.warn` comes out of the run as a `diagnostic`
 * event, once, and comes out again whenever the result is used again: by a node
 * skipped as unchanged, or from the cache.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createNodeCacheStore } from '@/cli/nodeCacheStore';
import type { Diagnostic, NodeDefinition, NodeExecutionContext } from '../packages/contracts/src/index.js';
import { createNodeRuntimeHost } from '../packages/runtime/src/node.js';
import { createRuntime } from '../packages/runtime/src/runtime.js';
import type { DefinitionNodeRegistration, RunOptions, RuntimeCacheStore, RuntimeCacheWrite } from '../packages/runtime/src/types.js';

const definition = {
  apiVersion: 1,
  runsOn: 'portable',
  inputs: { in: { kind: 'data', type: 'any', default: null } },
  outputs: { out: { kind: 'data', type: 'any' } },
  props: { say: { type: 'string', default: '' }, times: { type: 'int', default: 1 }, fail: { type: 'bool', default: false } },
} as const satisfies NodeDefinition;

const cooked: string[] = [];
function execute({ nodeId, inputs, props, outputs, warn }: NodeExecutionContext<typeof definition>) {
  cooked.push(nodeId);
  for (let time = 0; props.say && time < props.times; time += 1) warn?.(props.say);
  if (props.fail) throw new Error('it broke');
  outputs.out.set({ from: inputs.in ?? null });
}
const node = {
  kind: 'definition-v1', moduleId: 'project.Say', definition, loadExecute: async () => execute,
} satisfies DefinitionNodeRegistration<typeof definition>;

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

type Authored = { id: string; module?: string; props?: Record<string, unknown> };
/** The nodes in a chain, each reading the one before it. */
async function load(chain: readonly Authored[], { cache, auto = true, concurrency = 1 }: { cache?: RuntimeCacheStore; auto?: boolean; concurrency?: number } = {}) {
  const runtime = createRuntime({
    host: {
      ...createNodeRuntimeHost({ modules: { resolve: async () => null } }),
      ...(cache ? { cache, ...(auto ? { autoCache: { minMs: 0 } } : {}) } : {}),
    },
    nodes: [node as never],
    concurrency,
  });
  const port = (one: Authored, side: 'in' | 'out') => (one.module === 'cascade.core.Cache' ? 'value' : side);
  const graph = await runtime.load({
    version: '0.2',
    nodes: chain.map(({ id, module = 'project.Say', props = {} }) => ({ id, module, props })),
    connections: chain.slice(1).map((one, index) => [[chain[index]!.id, 0, port(chain[index]!, 'out')], [one.id, 0, port(one, 'in')]]),
  } as never);
  let heard: Diagnostic[] = [];
  graph.subscribe((event) => { if (event.type === 'diagnostic') heard.push(event.diagnostic); });
  return {
    graph,
    /** What one run said, and the nodes that cooked for it. */
    async run(options: RunOptions = {}) {
      heard = [];
      cooked.length = 0;
      const result = await graph.run(options);
      return { result, heard, said: heard.map(({ path: from, message }) => `${from}: ${message}`), cooked: [...cooked] };
    },
  };
}

const TALKER: Authored = { id: 'a', props: { say: 'no light', times: 3 } };
const CHAIN: Authored[] = [TALKER, { id: 'b' }, { id: 'c' }];
const NOTICES = [{ node: 'a', message: 'no light' }];

describe('a notice in a run', () => {
  it('is one diagnostic event for each node and message, and does not fail the run', async () => {
    const { run } = await load([TALKER, { id: 'b' }, { id: 'c', props: { say: 'no light' } }]);
    const { result, heard } = await run();
    expect(result.status).toBe('completed');
    expect(result.diagnostics).toEqual([]);
    expect(heard).toEqual(['a', 'c'].map((from) => ({ phase: 'run', code: 'node/notice', message: 'no light', path: from })));
    expect((await run()).said, 'the next run says it again').toEqual(['a: no light', 'c: no light']);
  });

  it.each([['serial', 1], ['concurrent', 4]])('is said again by a node skipped as unchanged (%s)', async (_name, concurrency) => {
    const { run } = await load(CHAIN, { concurrency });
    await run({ reuse: 'strict' });
    const again = await run({ reuse: 'strict' });
    expect(again.cooked).toEqual([]);
    expect(again.said).toEqual(['a: no light']);
  });

  it('never turns up in the message of a failure', async () => {
    const { run } = await load([TALKER, { id: 'b', props: { fail: true } }]);
    const { result, heard } = await run();
    expect(result.status).toBe('failed');
    expect(result.diagnostics.map((one) => one.message)).toEqual(['it broke']);
    expect(heard.map((one) => one.code)).toEqual(['node/notice', 'runtime/execution-failed']);
  });
});

describe('a notice and the cache', () => {
  it('comes with a stored result, from the node and from behind it', async () => {
    const { entries, store } = memoryStore();
    await (await load(CHAIN, { cache: store })).run();
    expect([...entries.values()].map((entry) => entry.manifest.notices)).toEqual([NOTICES, NOTICES, NOTICES]);
    const again = await (await load(CHAIN, { cache: store })).run();
    expect(again.cooked).toEqual([]);
    expect(again.said).toEqual(['a: no light']);
    // Only the last one's entry is left to say it.
    for (const name of [...entries.keys()]) if (!name.startsWith('c/')) entries.delete(name);
    const last = await (await load(CHAIN, { cache: store })).run({ skipHitCones: true });
    expect(last.cooked).toEqual([]);
    expect(last.said).toEqual(['a: no light']);
  });

  it('comes with a Cache node\'s value, and with what is cached after it', async () => {
    const { entries, store } = memoryStore();
    const chain: Authored[] = [TALKER, { id: 'keep', module: 'cascade.core.Cache' }, { id: 'after' }];
    await (await load(chain, { cache: store, auto: false })).run();
    const hit = await (await load(chain, { cache: store, auto: false })).run();
    expect(hit.cooked).toEqual(['after']);
    expect(hit.said).toEqual(['a: no light']);
    // `a` is cut, so what `after` stores has the notice from the hit.
    expect((await (await load(chain, { cache: store })).run()).cooked).toEqual(['after']);
    expect([...entries].find(([name]) => name.startsWith('after/'))?.[1].manifest.notices).toEqual(NOTICES);
  });

  it('is said by a node that cooked in one run and is a hit in the next, which cuts the one that said it', async () => {
    const { run } = await load(CHAIN, { cache: memoryStore().store });
    expect((await run({ reuse: 'strict', skipHitCones: true })).cooked).toEqual(['a', 'b', 'c']);
    const again = await run({ reuse: 'strict', skipHitCones: true });
    expect(again.cooked).toEqual([]);
    expect(again.said).toEqual(['a: no light']);
  });

  it('is absent from the manifest of a silent result, and from an entry made before notices, which still loads', async () => {
    const { entries, store } = memoryStore();
    await (await load([{ id: 'quiet' }], { cache: store })).run();
    expect([...entries.values()][0]!.manifest).not.toHaveProperty('notices');
    entries.clear();
    await (await load(CHAIN, { cache: store })).run();
    for (const [name, entry] of [...entries]) {
      const manifest = { ...entry.manifest };
      delete (manifest as Record<string, unknown>).notices;
      entries.set(name, { ...entry, manifest });
    }
    const old = await (await load(CHAIN, { cache: store })).run();
    expect(old.result.status).toBe('completed');
    expect(old.cooked).toEqual([]);
    expect(old.said).toEqual([]);
  });
});

describe('a notice in the store on disk', () => {
  let root = '';
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-notices-')); });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('replaces an entry that differs only in its notices, and keeps one that does not', async () => {
    const store = createNodeCacheStore(path.join(root, 'g.cascade'));
    const write = async (notices?: unknown) => {
      await store.write('n', 'k', {
        value: 1,
        protect: false,
        manifest: { format: 'cascade.cache', version: 1, node: 'n', key: 'k', engine: 'cascade.core.Cache', parents: [], ...(notices ? { notices } : {}) },
      });
      return (await store.read('n', 'k'))!.manifest;
    };
    expect(await write()).not.toHaveProperty('notices');
    const told = await write(NOTICES);
    expect(told.notices).toEqual(NOTICES);
    await new Promise((done) => setTimeout(done, 5));
    expect((await write(NOTICES)).created, 'the same entry was written again').toBe(told.created);
    expect(await write()).not.toHaveProperty('notices');
  });
});
