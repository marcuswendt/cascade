/**
 * The disk behind `cascade.core.Cache` on the headless host.
 *
 * Entries sit beside the graph, `<graph>.cache/<node-id>/<key>/`, in the layout
 * `cascade cache ls|clear` already reads (and the upres node writes):
 *
 *   manifest.json   format cascade.cache v1: key, input files and hashes, modules, cost, parents
 *   value.json      the cached value; a file it refers to is a path under `files/`
 *   files/          copies of the files the value points at (clone on APFS)
 *
 * File refs are COPIED, not linked: a later run rewrites `renders/x.png` in
 * place, and a hard link would change the cached value with it.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { RuntimeCacheHit, RuntimeCacheStore, RuntimeCacheWrite } from '../../packages/runtime/src/types.js';
import { settleProjectImages } from './headlessIo.js';
import { cacheRoot } from './locks/graphCache.js';

const FILE_KEYS = new Set(['path', 'npy']);

function unstorable(message: string): Error {
  return Object.assign(new Error(message), { code: 'cache/unstorable' });
}

async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex').slice(0, 32);
}

async function bytesIn(directory: string): Promise<number> {
  let total = 0;
  for (const item of await fs.readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, item.name);
    total += item.isDirectory() ? await bytesIn(full) : (await fs.stat(full)).size;
  }
  return total;
}

export function createNodeCacheStore(graphFile: string): RuntimeCacheStore {
  const graph = path.resolve(graphFile);
  const base = path.dirname(graph);
  const root = cacheRoot(graph);
  const known = new Map<string, string>();
  const resolve = (ref: string): string => (path.isAbsolute(ref) ? ref : path.join(base, ref));

  async function hashFile(ref: string): Promise<string | null> {
    if (ref.includes('\0')) return null;
    const file = resolve(ref);
    let stat;
    try {
      stat = await fs.stat(file);
    } catch {
      return null;
    }
    if (!stat.isFile()) return null;
    const stamp = `${file}:${stat.size}:${stat.mtimeMs}`;
    let hash = known.get(stamp);
    if (!hash) known.set(stamp, (hash = await sha256File(file)));
    return hash;
  }

  /** Copies the files a value points at into `files/` and returns the value with those paths made relative. */
  async function detach(value: unknown, directory: string, files: { ref: string; from: string }[], at = ''): Promise<unknown> {
    if (value === null || typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') return value;
    if (Array.isArray(value)) return Promise.all(value.map((item, index) => detach(item, directory, files, `${at}/${index}`)));
    if (typeof value !== 'object') throw unstorable(`${at || 'value'} is a ${typeof value}, not JSON`);
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw unstorable(`${at || 'value'} is a ${proto?.constructor?.name ?? 'class'}, not plain JSON`);
    const out: Record<string, unknown> = {};
    for (const [name, item] of Object.entries(value)) {
      if (item === undefined) continue;
      if (FILE_KEYS.has(name) && typeof item === 'string' && (await hashFile(item))) {
        const ref = `files/${files.length}-${path.basename(item)}`;
        files.push({ ref, from: resolve(item) });
        out[name] = ref;
      } else out[name] = await detach(item, directory, files, `${at}/${name}`);
    }
    return out;
  }

  function attach(value: unknown, directory: string, refs: ReadonlySet<string>): unknown {
    if (typeof value === 'string') return refs.has(value) ? path.join(directory, value) : value;
    if (Array.isArray(value)) return value.map((item) => attach(item, directory, refs));
    if (value && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, attach(item, directory, refs)]));
    return value;
  }

  return {
    digest: async (text) => createHash('sha256').update(text).digest('hex'),
    hashFile,
    async read(nodeId, key): Promise<RuntimeCacheHit | null> {
      const directory = path.join(root, nodeId, key);
      let manifest: Record<string, unknown>;
      let value: unknown;
      try {
        manifest = JSON.parse(await fs.readFile(path.join(directory, 'manifest.json'), 'utf8'));
        value = JSON.parse(await fs.readFile(path.join(directory, 'value.json'), 'utf8'));
      } catch {
        return null;
      }
      const refs = new Set(((manifest.files as { ref: string }[] | undefined) ?? []).map((file) => file.ref));
      // An entry whose copied file went missing is a miss, not a broken value.
      for (const ref of refs) if (!(await fs.stat(path.join(directory, ref)).catch(() => null))) return null;
      return { value: attach(value, directory, refs), manifest, path: directory, bytes: await bytesIn(directory) };
    },
    async write(nodeId, key, entry: RuntimeCacheWrite) {
      const directory = path.join(root, nodeId, key);
      const staging = `${directory}.tmp-${process.pid}`;
      // An image the run holds in memory is still being written behind: until it is a file the value
      // names nothing on disk, and the entry would keep a path to a transient `.cascade-cache` file.
      await settleProjectImages({ root: base });
      await fs.rm(staging, { recursive: true, force: true });
      await fs.mkdir(path.join(staging, 'files'), { recursive: true });
      try {
        const files: { ref: string; from: string }[] = [];
        const value = await detach(entry.value, staging, files);
        for (const file of files) await fs.copyFile(file.from, path.join(staging, file.ref), fs.constants.COPYFILE_FICLONE);
        await fs.writeFile(path.join(staging, 'value.json'), JSON.stringify(value));
        const created = new Date().toISOString();
        const parents = ((entry.manifest.parents as { node: string; key: string }[] | undefined) ?? []).map((parent) => ({
          ...parent,
          path: path.join(root, parent.node, parent.key),
        }));
        const manifest = {
          ...entry.manifest,
          parents,
          created,
          files: files.map((file) => ({ ref: file.ref, from: path.relative(base, file.from) })),
          protected: entry.protect,
        };
        await fs.writeFile(path.join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2));
        await fs.rm(directory, { recursive: true, force: true });
        await fs.rename(staging, directory);
        // The value handed on is the stored one, so a miss and a hit give downstream identical paths
        // (and a node that records where its input lives sees this entry as its parent either way).
        const stored = attach(value, directory, new Set(files.map((file) => file.ref)));
        return { path: directory, bytes: await bytesIn(directory), created, value: stored };
      } catch (error) {
        await fs.rm(staging, { recursive: true, force: true });
        throw error;
      }
    },
  };
}
