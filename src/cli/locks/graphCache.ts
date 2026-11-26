/**
 * `cascade cache ls|clear <graph> [node]`: the caches that sit beside a graph.
 *
 * A node that keeps an expensive result writes it to `<graph>.cache/<node-id>/<key>/`
 * with a `manifest.json` (format `cascade.cache`, version 1) naming the input file
 * and its content hash, the engine, settings, size, date, cost and the cache
 * entries it was built from (`parents`). This module only reads those manifests,
 * so any node, in any language, that writes one is listed and cleared the same way.
 * An entry whose cost is paid is `protected`: `clear` keeps it unless `--force`.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

export interface CacheParent { readonly node?: string; readonly key?: string; readonly path?: string }
export interface CacheEntry {
  readonly node: string;
  readonly key: string;
  readonly path: string;
  readonly bytes: number;
  readonly kind?: string;
  readonly engine?: string;
  readonly created?: string;
  readonly size?: number[];
  readonly input?: { readonly ref?: string; readonly hash?: string };
  readonly cost?: { readonly paid?: boolean; readonly engine?: string; readonly seconds?: number };
  readonly parents: readonly CacheParent[];
  readonly protected: boolean;
}

/** `<graph>.cache`, beside the graph file. */
export const cacheRoot = (graph: string): string => `${path.resolve(graph)}.cache`;

async function folderBytes(directory: string): Promise<number> {
  let total = 0;
  for (const item of await fs.readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, item.name);
    total += item.isDirectory() ? await folderBytes(full) : (await fs.stat(full)).size;
  }
  return total;
}

/** Every entry under the graph's cache, optionally one node's, in node then date order. */
export async function listCache(graph: string, node?: string): Promise<CacheEntry[]> {
  const root = cacheRoot(graph);
  const entries: CacheEntry[] = [];
  let nodes: string[];
  try { nodes = await fs.readdir(root); } catch { return entries; }
  for (const name of nodes.sort()) {
    if (node && name !== node.replace(/[^a-zA-Z0-9_-]/g, '_')) continue;
    const nodeDirectory = path.join(root, name);
    if (!(await fs.stat(nodeDirectory)).isDirectory()) continue;
    for (const key of (await fs.readdir(nodeDirectory)).sort()) {
      const directory = path.join(nodeDirectory, key);
      let manifest: Record<string, any>;
      try { manifest = JSON.parse(await fs.readFile(path.join(directory, 'manifest.json'), 'utf8')); } catch { continue; }
      if (manifest.format !== 'cascade.cache') continue;
      entries.push({
        node: name, key, path: directory, bytes: await folderBytes(directory),
        kind: manifest.kind, engine: typeof manifest.engine === 'string' ? manifest.engine : undefined, created: manifest.created, size: manifest.size,
        input: manifest.input, cost: manifest.cost, parents: manifest.parents ?? [],
        protected: Boolean(manifest.protected),
      });
    }
  }
  return entries.sort((a, b) => a.node.localeCompare(b.node) || String(a.created).localeCompare(String(b.created)));
}

export interface ClearResult { readonly removed: CacheEntry[]; readonly kept: CacheEntry[] }

/**
 * Remove a graph's cache entries: all, one node's, or one key. Protected (paid)
 * entries are kept unless `force`. With `tree`, a removed entry takes every
 * entry built from it with it (children found through `parents`), the same
 * protection applying to them.
 */
export async function clearCache(graph: string, options: { node?: string; key?: string; force?: boolean; tree?: boolean } = {}): Promise<ClearResult> {
  const all = await listCache(graph);
  const wanted = (entry: CacheEntry) => (!options.node || entry.node === options.node.replace(/[^a-zA-Z0-9_-]/g, '_')) && (!options.key || entry.key === options.key);
  let targets = all.filter(wanted);
  if (options.tree) {
    const chosen = new Set(targets.map((entry) => entry.key));
    for (let grew = true; grew;) {
      grew = false;
      for (const entry of all) {
        if (!chosen.has(entry.key) && entry.parents.some((parent) => parent.key && chosen.has(parent.key))) { chosen.add(entry.key); grew = true; }
      }
    }
    targets = all.filter((entry) => chosen.has(entry.key));
  }
  const removed: CacheEntry[] = [];
  const kept: CacheEntry[] = [];
  for (const entry of targets) {
    if (entry.protected && !options.force) { kept.push(entry); continue; }
    await fs.rm(entry.path, { recursive: true, force: true });
    removed.push(entry);
  }
  return { removed, kept };
}
