/**
 * `cascade.core.Cache`: a hit skips the upstream cook, a miss stores, and the
 * entry sits beside the graph in the layout `cascade cache` reads.
 *
 * The slow node appends a line to calls.log every time it executes, so "was
 * upstream cooked" is observable from outside the runtime.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runGraph } from '@/cli/runner';
import { clearCache, listCache } from '@/cli/locks/graphCache';

const roots: string[] = [];
// Only the Cache node is under test: on a busy machine these nodes pass 10 ms and would be cached by themselves.
beforeEach(() => { vi.stubEnv('CASCADE_CACHE_MIN_MS', '100000'); });
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const slow = (log: string) => `
import fs from 'node:fs';
export const definition = {
  apiVersion: 1, runsOn: 'portable', capabilities: [],
  inputs: { image: { kind: 'data', type: 'any', default: null } },
  outputs: { out: { kind: 'data', type: 'any' } },
  props: { n: { type: 'float', default: 1 }, file: { type: 'string', default: '' } }
};
export async function execute(context) {
  fs.appendFileSync(${JSON.stringify(log)}, context.nodeId + '\\n');
  const out = { n: context.props.n, upstream: context.inputs.image ?? null };
  if (context.props.file) out.path = context.props.file;
  context.outputs.out.set(out);
}
`;

function project(extra: Record<string, unknown> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-cache-node-'));
  roots.push(root);
  const log = path.join(root, 'calls.log');
  fs.writeFileSync(log, '');
  fs.mkdirSync(path.join(root, 'nodes', 'Slow'), { recursive: true });
  fs.writeFileSync(path.join(root, 'nodes', 'Slow', 'index.ts'), slow(log));
  fs.writeFileSync(path.join(root, 'plate.txt'), 'plate v1');
  const file = path.join(root, 'g.cascade');
  const write = (cacheProps: Record<string, unknown> = {}, slowProps: Record<string, unknown> = {}) =>
    fs.writeFileSync(file, JSON.stringify({
      version: '0.2',
      nodes: [
        { id: 'a', module: 'project.Slow', props: { file: 'plate.txt', ...slowProps } },
        { id: 'b', module: 'project.Slow' },
        { id: 'keep', module: 'cascade.core.Cache', props: cacheProps },
        { id: 'c', module: 'project.Slow' },
      ],
      connections: [
        [['a', 0, 'out'], ['b', 0, 'image']],
        [['b', 0, 'out'], ['keep', 0, 'value']],
        [['keep', 0, 'value'], ['c', 0, 'image']],
      ],
      ...extra,
    }));
  write();
  const calls = () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
  return { root, file, write, calls };
}

const run = async (file: string) => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  await runGraph({ file, json: true });
};

describe('cascade.core.Cache', () => {
  it('stores on a miss, then skips the upstream cook on a hit', async () => {
    const { file, calls } = project();
    await run(file);
    expect(calls()).toEqual(['a', 'b', 'c']);
    const entries = await listCache(file, 'keep');
    expect(entries).toHaveLength(1);
    expect(entries[0]!.protected).toBe(false);

    await run(file);
    // a and b are upstream of the hit and nothing else reads them; c is downstream and cooks.
    expect(calls()).toEqual(['a', 'b', 'c', 'c']);
    expect(await listCache(file, 'keep')).toHaveLength(1);
  }, 60_000);

  it('keys on file content: editing the file upstream is a miss', async () => {
    const { root, file, calls } = project();
    await run(file);
    fs.writeFileSync(path.join(root, 'plate.txt'), 'plate v2, longer');
    await run(file);
    expect(calls()).toEqual(['a', 'b', 'c', 'a', 'b', 'c']);
    expect(await listCache(file, 'keep')).toHaveLength(2);
  }, 60_000);

  it('read-only never computes and fails on a miss; rebuild recomputes', async () => {
    const { file, write, calls } = project();
    write({ mode: 'read-only' });
    await expect(run(file)).rejects.toThrow(/read-only|nothing is stored/);
    expect(calls()).toEqual([]);

    write({ mode: 'auto' });
    await run(file);
    write({ mode: 'read-only' });
    await run(file);
    expect(calls()).toEqual(['a', 'b', 'c', 'c']);

    write({ mode: 'rebuild' });
    await run(file);
    expect(calls()).toEqual(['a', 'b', 'c', 'c', 'a', 'b', 'c']);
    expect(await listCache(file, 'keep')).toHaveLength(1);
  }, 60_000);

  it('keeps cooking an upstream node that another branch still reads', async () => {
    const { file, calls } = project();
    const graph = JSON.parse(fs.readFileSync(file, 'utf8'));
    graph.nodes.push({ id: 'd', module: 'project.Slow' });
    graph.connections.push([['a', 0, 'out'], ['d', 0, 'image']]);
    fs.writeFileSync(file, JSON.stringify(graph));
    await run(file);
    const first = calls().length;
    await run(file);
    const second = calls().slice(first).sort();
    // b is only read through the cache, so it is skipped; a feeds d, so it cooks.
    expect(second).toEqual(['a', 'c', 'd']);
  }, 60_000);

  it('copies files the value points at into the entry', async () => {
    const { file } = project();
    await run(file);
    const [entry] = await listCache(file, 'keep');
    const manifest = JSON.parse(fs.readFileSync(path.join(entry!.path, 'manifest.json'), 'utf8'));
    expect(manifest.files).toHaveLength(1);
    expect(fs.readFileSync(path.join(entry!.path, manifest.files[0].ref), 'utf8')).toBe('plate v1');
  }, 60_000);

  it('layers: the second cache names the first as parent, and a tree clear follows it', async () => {
    const { file, calls } = project();
    const graph = JSON.parse(fs.readFileSync(file, 'utf8'));
    graph.nodes.push({ id: 'keep2', module: 'cascade.core.Cache' });
    graph.connections.push([['c', 0, 'out'], ['keep2', 0, 'value']]);
    fs.writeFileSync(file, JSON.stringify(graph));
    await run(file);
    const [first] = await listCache(file, 'keep');
    const [second] = await listCache(file, 'keep2');
    expect(second!.parents).toEqual([expect.objectContaining({ node: 'keep', key: first!.key })]);
    const before = calls().length;
    await run(file);
    // keep2 hits: c, keep and everything above it are skipped.
    expect(calls().length).toBe(before);
    const cleared = await clearCache(file, { node: 'keep', tree: true });
    expect(cleared.removed.map((item) => item.node).sort()).toEqual(['keep', 'keep2']);
  }, 60_000);

  it('records parents so caches layer and clear as a tree, and protect survives a plain clear', async () => {
    const { root, file, write } = project();
    fs.mkdirSync(path.join(root, 'nodes', 'Slow'), { recursive: true });
    write({ protect: true });
    await run(file);
    const [entry] = await listCache(file, 'keep');
    expect(entry!.protected).toBe(true);
    expect(entry!.input?.hash ?? null).toBeNull();
    const manifest = JSON.parse(fs.readFileSync(path.join(entry!.path, 'manifest.json'), 'utf8'));
    expect(manifest.input.files).toEqual([expect.objectContaining({ path: 'plate.txt' })]);
    expect(manifest.modules).toContain('project.Slow');
    expect((await clearCache(file, { node: 'keep' })).kept).toHaveLength(1);
    expect((await clearCache(file, { node: 'keep', force: true })).removed).toHaveLength(1);
  }, 60_000);
});

/**
 * The automatic per-node cache, through a Subnet. Graph: a -> [sub: in -> s1 -> out] -> z,
 * every node a Slow that logs each cook. Boundaries are keyed, not stored; what is inside is.
 */
describe('automatic cache through a subnet', () => {
  const impure = (log: string) => slow(log).replace('export async function execute(context) {', 'export async function execute(context) {\n  void typeof runStage; // a node naming runStage opts out of the automatic cache');
  function subnetProject() {
    const base = project();
    fs.mkdirSync(path.join(base.root, 'nodes', 'Impure'), { recursive: true });
    fs.writeFileSync(path.join(base.root, 'nodes', 'Impure', 'index.ts'), impure(path.join(base.root, 'calls.log')));
    const write = (inner: Record<string, unknown> = {}, innerModule = 'project.Slow', tailModule = 'project.Slow') =>
      fs.writeFileSync(base.file, JSON.stringify({
        version: '0.2',
        nodes: [
          { id: 'a', module: 'project.Slow', props: { file: 'plate.txt' } },
          { id: 'sub', module: 'cascade.core.Subnet' },
          { id: 'in', module: 'cascade.core.Input', parent: 'sub', props: { inputIndex: 0 } },
          { id: 's1', module: innerModule, parent: 'sub', props: inner },
          { id: 'out', module: 'cascade.core.Output', parent: 'sub', props: { outputIndex: 0 } },
          { id: 'z', module: tailModule },
        ],
        connections: [
          [['a', 0, 'out'], ['sub', 0, 'input_0']],
          [['in', 0, 'output'], ['s1', 0, 'image']],
          [['s1', 0, 'out'], ['out', 0, 'input']],
          [['sub', 0, 'output_0'], ['z', 0, 'image']],
        ],
      }));
    write();
    return { ...base, write };
  }
  const withCache = async (body: () => Promise<void>) => {
    const saved = { min: process.env.CASCADE_CACHE_MIN_MS, off: process.env.CASCADE_NO_CACHE };
    process.env.CASCADE_CACHE_MIN_MS = '0';
    delete process.env.CASCADE_NO_CACHE;
    try { await body(); } finally {
      for (const [key, value] of [['CASCADE_CACHE_MIN_MS', saved.min], ['CASCADE_NO_CACHE', saved.off]] as const) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  };

  it('a warm run skips the node inside the subnet', () => withCache(async () => {
    const { file, calls } = subnetProject();
    await run(file);
    expect(calls().sort()).toEqual(['a', 's1', 'z']);
    expect((await listCache(file, 's1')).length).toBe(1);
    await run(file);
    expect(calls()).toHaveLength(3);
  }));

  it('a changed prop inside the subnet misses, and so does a changed file upstream', () => withCache(async () => {
    const { root, file, write, calls } = subnetProject();
    await run(file);
    write({ n: 2 });
    await run(file);
    // s1 changed and z reads it: both cook again; a is unchanged and stays cached.
    expect(calls().slice(3).sort()).toEqual(['s1', 'z']);
    fs.writeFileSync(path.join(root, 'plate.txt'), 'plate v2, longer');
    await run(file);
    expect(calls().slice(5).sort()).toEqual(['a', 's1', 'z']);
  }));

  it('an impure node inside a subnet still cooks every run, and so does what reads it', () => withCache(async () => {
    const { file, write, calls } = subnetProject();
    write({}, 'project.Impure');
    await run(file);
    await run(file);
    expect(calls().filter((id) => id === 's1')).toHaveLength(2);
    expect(calls().filter((id) => id === 'z')).toHaveLength(2);
    expect(calls().filter((id) => id === 'a')).toHaveLength(1);
  }));

  it('a hit at the end skips the unstorable node inside the subnet that only feeds it, and its source', () => withCache(async () => {
    const { root, file, write, calls } = subnetProject();
    // Hole cooks like Slow but its output holds a typed array, which no entry can store.
    fs.mkdirSync(path.join(root, 'nodes', 'Hole'), { recursive: true });
    fs.writeFileSync(path.join(root, 'nodes', 'Hole', 'index.ts'), slow(path.join(root, 'calls.log')).replace('context.outputs.out.set(out);', 'out.big = new Float32Array(2); context.outputs.out.set(out);'));
    // Lite drops what it reads, so its own output is plain JSON and storable.
    fs.mkdirSync(path.join(root, 'nodes', 'Lite'), { recursive: true });
    fs.writeFileSync(path.join(root, 'nodes', 'Lite', 'index.ts'), slow(path.join(root, 'calls.log')).replace('upstream: context.inputs.image ?? null', 'upstream: null'));
    write({}, 'project.Hole', 'project.Lite');
    await run(file);
    expect(calls().sort()).toEqual(['a', 's1', 'z']);
    expect(await listCache(file, 's1')).toHaveLength(0);
    await run(file);
    // z hits; s1 and a only fed it (through the subnet boundary), so neither cooks.
    expect(calls()).toHaveLength(3);
  }));

  it('plans and hashes nothing on a graph where nothing can be cached', async () => {
    const { planAutoCache } = await import('../packages/runtime/src/autoCache.js');
    let hashed = 0;
    let digested = 0;
    const store = { digest: async () => { digested++; return 'x'.repeat(64); }, hashFile: async () => { hashed++; return null; } };
    const view = (id: string, sources: { input: string; nodeId: string; output: string }[] = []) =>
      [id, { id, moduleId: 'm', props: { file: 'plate.txt' }, inputs: {}, seed: 1, sources, stateful: false }] as const;
    const candidate = (id: string) => ({ id, moduleId: 'm', pure: false, stores: false, source: '' });
    const plan = await planAutoCache(
      [candidate('a'), candidate('b')],
      new Map([view('a'), view('b', [{ input: 'image', nodeId: 'a', output: 'out' }])]),
      new Set(),
      store as never,
    );
    expect(plan.keys.size).toBe(0);
    expect([hashed, digested]).toEqual([0, 0]);
  });
});
