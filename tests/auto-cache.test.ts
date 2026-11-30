/**
 * The automatic per-node cache: a second identical run cooks nothing, a changed
 * prop cooks only what depends on it, impure nodes are never stored, the store
 * evicts least recently used first, and a damaged entry is a miss.
 *
 * Each project node appends its id to calls.log when it executes, so "was it
 * cooked" is observable from outside the runtime.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { runGraph } from '@/cli/runner';
import { clearCache, listCache } from '@/cli/locks/graphCache';
import { createNodeCacheStore } from '@/cli/nodeCacheStore';

const roots: string[] = [];
const saved = { min: process.env.CASCADE_CACHE_MIN_MS, off: process.env.CASCADE_NO_CACHE };
beforeEach(() => {
  process.env.CASCADE_CACHE_MIN_MS = '0';
  delete process.env.CASCADE_NO_CACHE;
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const [key, value] of [['CASCADE_CACHE_MIN_MS', saved.min], ['CASCADE_NO_CACHE', saved.off]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const nodeSource = (log: string, capabilities: string[], refField: boolean) => `
import fs from 'node:fs';
export const definition = {
  apiVersion: 1, runsOn: '${capabilities.length ? 'server' : 'portable'}', capabilities: ${JSON.stringify(capabilities)},
  inputs: { image: { kind: 'data', type: 'any', default: null } },
  outputs: { out: { kind: 'data', type: 'any' } },
  props: { n: { type: 'float', default: 1 }, file: { type: 'string', default: '' } }
};
export async function execute(context) {
  fs.appendFileSync(${JSON.stringify(log)}, context.nodeId + '\\n');
  const out = { n: context.props.n, upstream: context.inputs.image ?? null };
  if (context.props.file) out.${refField ? 'plate' : 'path'} = context.props.file;
  context.outputs.out.set(out);
}
`;

function project(nodes: { id: string; module: string; props?: Record<string, unknown> }[], chain: string[]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-auto-cache-'));
  roots.push(root);
  const log = path.join(root, 'calls.log');
  fs.writeFileSync(log, '');
  for (const [name, capabilities, refField] of [['Slow', [], false], ['Plate', [], true], ['Writer', ['files'], false]] as const) {
    fs.mkdirSync(path.join(root, 'nodes', name), { recursive: true });
    fs.writeFileSync(path.join(root, 'nodes', name, 'index.ts'), nodeSource(log, [...capabilities], refField));
  }
  fs.writeFileSync(path.join(root, 'plate.txt'), 'plate v1');
  const file = path.join(root, 'g.cascade');
  const write = (props: Record<string, Record<string, unknown>> = {}) =>
    fs.writeFileSync(file, JSON.stringify({
      version: '0.2',
      nodes: nodes.map((node) => ({ ...node, props: { ...node.props, ...props[node.id] } })),
      connections: chain.slice(1).map((id, index) => [[chain[index], 0, 'out'], [id, 0, 'image']]),
    }));
  write();
  const calls = () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
  const reset = () => fs.writeFileSync(log, '');
  return { root, file, write, calls, reset };
}

const run = async (file: string) => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  await runGraph({ file, json: true });
};

const slowChain = () =>
  project(
    [
      { id: 'a', module: 'project.Slow' },
      { id: 'b', module: 'project.Slow' },
      { id: 'c', module: 'project.Slow' },
    ],
    ['a', 'b', 'c'],
  );

describe('automatic node cache', () => {
  it('cooks nothing on a second identical run, and only the changed node after a last-prop change', async () => {
    const { file, write, calls, reset } = slowChain();
    await run(file);
    expect(calls()).toEqual(['a', 'b', 'c']);
    reset();
    await run(file);
    expect(calls()).toEqual([]);
    write({ c: { n: 7 } });
    await run(file);
    expect(calls()).toEqual(['c']);
  });

  it('recooks everything under CASCADE_NO_CACHE=1 and stores nothing', async () => {
    const { file, calls, reset } = slowChain();
    process.env.CASCADE_NO_CACHE = '1';
    await run(file);
    reset();
    await run(file);
    expect(calls()).toEqual(['a', 'b', 'c']);
    expect(await listCache(file)).toHaveLength(0);
  });

  it('does not store a node that declares files, nor anything downstream of it', async () => {
    const { file, calls, reset } = project(
      [
        { id: 'a', module: 'project.Slow' },
        { id: 'w', module: 'project.Writer' },
        { id: 'c', module: 'project.Slow' },
      ],
      ['a', 'w', 'c'],
    );
    await run(file);
    expect((await listCache(file)).map((entry) => entry.node)).toEqual(['a']);
    reset();
    await run(file);
    expect(calls()).toEqual(['w', 'c']);
  });

  it('re-checks a project file named by a field other than path', async () => {
    const { root, file, calls, reset } = project([{ id: 'p', module: 'project.Plate', props: { file: 'plate.txt' } }], ['p']);
    await run(file);
    reset();
    await run(file);
    expect(calls()).toEqual([]);
    fs.writeFileSync(path.join(root, 'plate.txt'), 'plate v2, longer');
    await run(file);
    expect(calls()).toEqual(['p']);
  });

  it('treats an entry whose files/ went missing as a miss, not a break', async () => {
    const { root, file, calls, reset } = project([{ id: 'p', module: 'project.Slow', props: { file: 'plate.txt' } }], ['p']);
    await run(file);
    const [entry] = await listCache(file);
    expect(fs.readdirSync(path.join(entry!.path, 'files'))).toHaveLength(1);
    fs.rmSync(path.join(entry!.path, 'files'), { recursive: true, force: true });
    reset();
    await run(file);
    expect(calls()).toEqual(['p']);
    expect(fs.existsSync(path.join(root, 'plate.txt'))).toBe(true);
  });

  it('feeds an image node from a stored entry (the path is project-relative) and saves the same bytes', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-auto-cache-img-')));
    roots.push(root);
    const raw = Buffer.alloc(64 * 48 * 3);
    for (let i = 0; i < raw.length; i++) raw[i] = (i * 2654435761) >>> 24;
    await sharp(raw, { raw: { width: 64, height: 48, channels: 3 } }).png().toFile(path.join(root, 'in.png'));
    const file = path.join(root, 'g.cascade');
    const write = (radius: number) =>
      fs.writeFileSync(file, JSON.stringify({
        version: '0.2',
        nodes: [
          { id: 'n0', module: 'cascade.image.Image', props: { file: 'in.png', resolutionMode: 'fixed', fixedResolution: [64, 48] } },
          { id: 'n1', module: 'cascade.image.Blur', props: { radius: 3 } },
          { id: 'n2', module: 'cascade.image.Invert', props: {} },
          { id: 'n3', module: 'cascade.image.Blur', props: { radius } },
        ],
        connections: [[['n0', 0, 'image'], ['n1', 0, 'image']], [['n1', 0, 'image'], ['n2', 0, 'image']], [['n2', 0, 'image'], ['n3', 0, 'image']]],
      }));
    const saved = async (radius: number, name: string) => {
      write(radius);
      vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      await runGraph({ file, json: true, nodes: ['n3'], out: path.join(root, name) });
      return fs.readFileSync(path.join(root, name, fs.readdirSync(path.join(root, name))[0]!));
    };
    await saved(5, 'a');
    const warm = await saved(6, 'b');
    process.env.CASCADE_NO_CACHE = '1';
    const plain = await saved(6, 'c');
    expect(warm.equals(plain)).toBe(true);
  });

  it('evicts least recently used entries past the limit', async () => {
    const { file } = slowChain();
    const store = createNodeCacheStore(file, { limitBytes: 5000 });
    const entry = (key: string) => ({
      value: { outputs: { text: key.repeat(2000) } },
      protect: false,
      manifest: { format: 'cascade.cache', version: 1, node: 'n', key, kind: 'outputs', input: { files: [] }, engine: 'auto', modules: [], settings: {}, cost: { paid: false, seconds: 1 }, parents: [] },
    });
    await store.write('n', 'k1', entry('1'));
    await store.write('n', 'k2', entry('2'));
    await store.write('n', 'k3', entry('3'));
    const manifest = (key: string) => path.join(listDirectory(file), 'n', key, 'manifest.json');
    fs.utimesSync(manifest('k1'), new Date(1000), new Date(1000));
    fs.utimesSync(manifest('k2'), new Date(3000), new Date(3000));
    fs.utimesSync(manifest('k3'), new Date(2000), new Date(2000));
    await store.trim!();
    const left = (await listCache(file, 'n')).map((item) => item.key).sort();
    expect(left).toContain('k2');
    expect(left).not.toContain('k1');
  });

  it('a trust-mode value mutated right after the cook cannot corrupt the stored entry', async () => {
    const { file } = slowChain();
    const store = createNodeCacheStore(file);
    const value = { bundle: { a: 1, list: [1, 2, 3], nested: { n: 'kept' } } };
    // The runtime hands the write over without waiting for it; the next node may mutate the shared object at once.
    const pending = store.write('n', 'k', {
      value,
      protect: false,
      manifest: { format: 'cascade.cache', version: 1, node: 'n', key: 'k', kind: 'outputs', input: { files: [] }, engine: 'auto', modules: [], settings: {}, cost: { paid: false, seconds: 1 }, parents: [] },
    });
    value.bundle.a = 999;
    value.bundle.list.push(4);
    value.bundle.nested.n = 'corrupted';
    await pending;
    const hit = await store.read('n', 'k');
    expect(hit?.value).toEqual({ bundle: { a: 1, list: [1, 2, 3], nested: { n: 'kept' } } });
  });

  it('lists and clears automatic entries with cache ls and clear', async () => {
    const { file } = slowChain();
    await run(file);
    const entries = await listCache(file);
    expect(entries.map((item) => item.node)).toEqual(['a', 'b', 'c']);
    expect(entries.every((item) => item.engine === 'auto' && !item.protected)).toBe(true);
    const cleared = await clearCache(file, { node: 'b' });
    expect(cleared.removed).toHaveLength(1);
    expect((await listCache(file)).map((item) => item.node)).toEqual(['a', 'c']);
    await clearCache(file);
    expect(await listCache(file)).toHaveLength(0);
  });
});

const listDirectory = (file: string) => `${path.resolve(file)}.cache`;
