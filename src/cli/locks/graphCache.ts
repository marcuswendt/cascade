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
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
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

// ---- replacing an entry while other processes read and write it ----
//
// A new entry is built in `<entry>.tmp-<pid>-<id>` and renamed in; the old one
// steps aside to `<entry>.old` for that moment. Neither is an entry.

const LEFTOVER = /(?:\.old|\.tmp-(\d+)(?:-[0-9a-f]+)?)+$/;
const pause = (ms: number): Promise<void> => new Promise((done) => { setTimeout(done, ms); });

/** A folder of this process alone, beside the entry. */
export const stagingFor = (directory: string): string => `${directory}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;

/** Puts back an old entry whose replacement was cut off. One that is only being replaced gets a moment to finish. */
export async function restoreEntry(directory: string): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) {
    if (existsSync(directory) || !existsSync(`${directory}.old`)) return;
    await pause(5);
  }
  // Fails when another process got there first: then there is an entry.
  await fs.rename(`${directory}.old`, directory).catch(() => {});
}

/** Moved away whole and then deleted, so no one finds it half gone or loses what is put in its place. */
async function discard(directory: string): Promise<void> {
  const away = stagingFor(directory);
  try { await fs.rename(directory, away); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  await fs.rm(away, { recursive: true, force: true });
}

/** The old one first: alone it would be put back. */
export async function removeEntry(directory: string): Promise<void> {
  await discard(`${directory}.old`);
  await discard(directory);
}

/** Puts a finished folder in the entry's place, again when another process fills that place first. */
export async function placeEntry(staging: string, directory: string): Promise<void> {
  const taken = (error: unknown) => ['ENOTEMPTY', 'EEXIST', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '');
  for (let turn = 0; ; turn += 1) {
    try { await fs.rename(staging, directory); break; } catch (error) { if (!taken(error) || turn >= 200) throw error; }
    if (turn) await pause(Math.random() * 5);
    await discard(`${directory}.old`);
    await fs.rename(directory, `${directory}.old`).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT' && !taken(error)) throw error; });
  }
  await discard(`${directory}.old`);
}

/** The entries in a node's folder; an old one left alone is put back first. */
export async function entryKeys(nodeDirectory: string): Promise<string[]> {
  const names = await fs.readdir(nodeDirectory);
  for (const name of names) if (name.endsWith('.old')) await restoreEntry(path.join(nodeDirectory, name.slice(0, -4)));
  return [...new Set(names.map((name) => (name.endsWith('.old') ? name.slice(0, -4) : name)))]
    .filter((name) => !LEFTOVER.test(name) && existsSync(path.join(nodeDirectory, name))).sort();
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

/** Deletes what cut-off writes left beside the entries `cleared` names; never what a running process is still writing. */
async function clearLeftovers(root: string, cleared: (node: string, key: string) => boolean): Promise<void> {
  for (const node of await fs.readdir(root).catch(() => [] as string[])) {
    for (const name of await fs.readdir(path.join(root, node)).catch(() => [] as string[])) {
      const match = LEFTOVER.exec(name);
      if (!match || !cleared(node, name.slice(0, match.index)) || (match[1] && alive(Number(match[1])))) continue;
      await fs.rm(path.join(root, node, name), { recursive: true, force: true });
    }
  }
}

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
    for (const key of await entryKeys(nodeDirectory)) {
      const directory = path.join(nodeDirectory, key);
      let manifest: Record<string, any>;
      let bytes: number;
      try {
        manifest = JSON.parse(await fs.readFile(path.join(directory, 'manifest.json'), 'utf8'));
        bytes = await folderBytes(directory);
      } catch { continue; }
      if (manifest.format !== 'cascade.cache') continue;
      entries.push({
        node: name, key, path: directory, bytes,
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
    await removeEntry(entry.path);
    removed.push(entry);
  }
  const gone = new Set(removed.map((entry) => `${entry.node}/${entry.key}`));
  await clearLeftovers(cacheRoot(graph), (node, key) => gone.has(`${node}/${key}`));
  return { removed, kept };
}
