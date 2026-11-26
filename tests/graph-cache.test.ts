import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearCache, listCache } from '../src/cli/locks/graphCache.js';

let dir: string;
let graph: string;

async function entry(node: string, key: string, manifest: Record<string, unknown>, bytes = 10): Promise<void> {
  const directory = path.join(`${graph}.cache`, node, key);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, 'master.npy'), Buffer.alloc(bytes));
  await fs.writeFile(path.join(directory, 'manifest.json'), JSON.stringify({ format: 'cascade.cache', version: 1, node, key, ...manifest }));
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-cache-'));
  graph = path.join(dir, 'g.cascade');
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

describe('cascade cache ls|clear', () => {
  it('lists entries beside the graph with size, cost and parents', async () => {
    await entry('a', 'k1', { engine: 'realesrgan', created: '2026-11-26T08:00:00Z', cost: { paid: false } }, 100);
    await entry('b', 'k2', { engine: 'topaz', created: '2026-11-26T09:00:00Z', protected: true, cost: { paid: true }, parents: [{ node: 'a', key: 'k1' }] }, 50);
    const all = await listCache(graph);
    expect(all.map((item) => `${item.node}/${item.key}`)).toEqual(['a/k1', 'b/k2']);
    expect(all[0]!.bytes).toBeGreaterThanOrEqual(100);
    expect(all[1]!.parents).toEqual([{ node: 'a', key: 'k1' }]);
    expect((await listCache(graph, 'b')).length).toBe(1);
    expect(await listCache(path.join(dir, 'none.cascade'))).toEqual([]);
  });

  it('keeps paid entries unless forced, and clears a tree through parents', async () => {
    await entry('a', 'k1', { cost: { paid: false } });
    await entry('b', 'k2', { protected: true, cost: { paid: true }, parents: [{ node: 'a', key: 'k1' }] });
    await entry('c', 'k3', { cost: { paid: false }, parents: [{ node: 'a', key: 'k1' }] });
    const tree = await clearCache(graph, { node: 'a', tree: true });
    expect(tree.removed.map((item) => item.key).sort()).toEqual(['k1', 'k3']);
    expect(tree.kept.map((item) => item.key)).toEqual(['k2']);
    const forced = await clearCache(graph, { node: 'b', force: true });
    expect(forced.removed.map((item) => item.key)).toEqual(['k2']);
    expect(await listCache(graph)).toEqual([]);
  });
});
