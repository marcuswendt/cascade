/**
 * The disk behind `cascade.core.Cache` on the headless host.
 *
 * Entries sit beside the graph, `<graph>.cache/<node-id>/<key>/`, in the layout
 * `cascade cache ls|clear` already reads (and the upres node writes):
 *
 *   manifest.json   format cascade.cache v1: key, input files and hashes, modules, cost, parents
 *   value.json      the cached value; a file it refers to is a path under `files/`
 *                   and `reads`: every file the node and all before it read (`nodeFiles.ts`), checked on each hit
 *   files/          copies of the files the value points at (clone on APFS)
 *
 * File refs are COPIED, not linked: a later run rewrites `renders/x.png` in
 * place, and a hard link would change the cached value with it.
 */
import { createHash } from 'node:crypto';
import { projectRootOf } from '../../server/src/derivatives.js';
import { digestHex } from '../../server/src/hash.js';
import { createReadStream, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import path from 'node:path';
import { callsStage } from '../../packages/runtime/src/autoCache.js';
import { CACHE_MODULE } from '../../packages/runtime/src/nodeCache.js';
import type { RuntimeCacheHit, RuntimeCacheStore, RuntimeCacheWrite } from '../../packages/runtime/src/types.js';
import { noteCachedCopy, settleProjectImages } from './headlessIo.js';
import { FileLog, fileStamp, listHash, look, moduleReads, recordReads, type ModuleReads, type SeenRead, type StoredRead, type Untracked } from './nodeFiles.js';
import { cascadeVersion } from '../../server/src/stageCache.js';
import { cacheRoot, entryKeys, placeEntry, removeEntry, restoreEntry, stagingFor } from './locks/graphCache.js';

/** Automatic entries per graph beyond which the least recently used are removed: 20 GB. */
const AUTO_CACHE_LIMIT_BYTES = 20 * 1024 ** 3;

/** `--no-cache` (on run, cook, render, sweep) sets this, and render workers inherit it. */
export const autoCacheEnabled = (): boolean => process.env.CASCADE_NO_CACHE !== '1';

/**
 * `--final` (render, sweep) and `--prores` set this: a stored result is used, and
 * a new one stored, only when every file behind it is known (`untrackedIn`).
 * `CASCADE_NO_CACHE` wins over it: then there is no store at all.
 */
const isFinal = (): boolean => process.env.CASCADE_FINAL === '1';

let tellFinal = (nodeId: string, why: string): void => console.error(finalCookLine(nodeId, why));
export const finalCookLine = (nodeId: string, why: string): string => `Cache "${nodeId}" cooked for this final: ${why}`;
/** Where a final says why it cooked a Cache node; a render worker sends it to its parent. */
export function onFinalCook(tell: (nodeId: string, why: string) => void): void { tellFinal = tell; }

/**
 * A node that cooked faster than this (ms) is cheaper to cook again than to keep.
 * 10, not 25: a node left out of the cache next to cached ones re-cooks on every
 * later run and first decodes its input from the cache's PNG (about 150 ms at 8 MP),
 * so as nodes got faster (round 5, 20-30 ms on 8 MP) the old line left holes in chains.
 */
export function autoCacheMinMs(): number {
  const set = Number(process.env.CASCADE_CACHE_MIN_MS);
  return process.env.CASCADE_CACHE_MIN_MS && Number.isFinite(set) && set >= 0 ? set : 10;
}

const safeName = (nodeId: string): string => nodeId.replace(/[^a-zA-Z0-9_-]/g, '_');

/**
 * What makes the nodes' values besides their props: the version, and in a source
 * checkout (where nodes change without a version bump) the newest edit under the
 * code that cooks. A published build is its version.
 */
let stamp: string | undefined;
function engineStamp(): string {
  if (stamp !== undefined) return stamp;
  let newest = 0;
  let count = 0;
  if (import.meta.url.endsWith('.ts')) {
    const root = path.resolve(fileURLToPath(import.meta.url), '..', '..', '..');
    const walk = (directory: string): void => {
      let items;
      try { items = readdirSync(directory, { withFileTypes: true }); } catch { return; }
      for (const item of items) {
        const full = path.join(directory, item.name);
        if (item.isDirectory()) { if (item.name !== 'node_modules') walk(full); }
        else if (/\.(ts|py|json)$/.test(item.name)) { count += 1; newest = Math.max(newest, statSync(full).mtimeMs); }
      }
    };
    for (const folder of ['packages/runtime/src', 'server/src', 'src/cli', 'src/engine']) walk(path.join(root, folder));
  }
  return (stamp = `${cascadeVersion()}:${count}:${Math.round(newest)}`);
}

const FILE_KEYS = new Set(['path', 'npy']);

/** A deep copy of the JSON-shaped parts of a value; anything else is left as it is (and refused later by `detach`). */
function plainCopy(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plainCopy);
  if (value && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, plainCopy(item)]));
  }
  return value;
}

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

/** What an entry says of its files. An entry without `reads` is older than this and counts as untracked. */
interface FileRecord { tracking?: number; reads: StoredRead[]; untracked: Untracked[]; covers: string[] }

type TrackedNode = Parameters<NonNullable<RuntimeCacheStore['track']>>[0];

type Known =
  | { readonly at: number; readonly log: FileLog; readonly module: ModuleReads | undefined; readonly untracked: readonly string[] }
  | { readonly at: number; readonly entry: FileRecord };

/**
 * Raised whenever tracking learns to see more. An entry another version wrote may
 * be missing a flag this one would set, so it counts as untracked.
 */
export const TRACKING_VERSION = 2;

/** Why a stored result may depend on something no one watched; null when every file behind it is in `reads`. */
export function untrackedIn(manifest: Readonly<Record<string, unknown>>): string | null {
  if (!Array.isArray(manifest.reads)) return 'stored before file reads were recorded';
  if (manifest.tracking !== TRACKING_VERSION) return 'stored by another version of the file tracking';
  const [first] = (manifest.untracked as Untracked[] | undefined) ?? [];
  return first ? `${first.node}: ${first.reason}` : null;
}

/** A path the run made: intermediates named by their content, and copies inside this graph's own cache. */
const madeByRun = (file: string, base: string, root: string): boolean =>
  file.includes(`${path.sep}${path.basename(root)}${path.sep}`) ||
  (file.startsWith(path.join(base, '.cascade-cache') + path.sep) && /\.[0-9a-f]{12}(?:\.[^/\\]*)?$/.test(path.basename(file)));

/** `file` is `folder` or in it. */
const inside = (file: string, folder: string): boolean => file === folder || file.startsWith(folder + path.sep);

/**
 * The files behind one graph's stored results: what each node read at its
 * latest cook, gathered for an entry over the node and everything before it.
 * The store writes the answer on the entry and asks `holds` on a hit.
 */
function createReadLog({ base, root, resolve, hashFile }: { base: string; root: string; resolve(ref: string): string; hashFile(ref: string): Promise<string | null> }) {
  const nodes = new Map<string, Known>();
  let clock = 0;
  const refOf = (file: string): string => (inside(file, base) ? path.relative(base, file) || '.' : file);

  const own = (node: TrackedNode): Extract<Known, { log: unknown }> => {
    const module = node.execute && moduleReads(node.execute);
    const untracked = [...node.capabilities.filter((name) => name !== 'assets' && name !== 'files').map((name) => `the ${name} capability`), ...(module?.untracked ?? [])];
    // What the node uses when the host has it. A card is only out of the picture when the plan says software.
    for (const name of node.optionalCapabilities ?? [])
      if (name !== 'assets' && name !== 'files' && !(name === 'gpu' && node.plannedOn === 'software')) untracked.push(`the ${name} capability, when there is one`);
    if (!module && !node.moduleId.startsWith('cascade.')) untracked.push('its code was not read');
    if (node.moduleId.startsWith('cascade.gen.')) untracked.push('the network');
    if (node.execute && callsStage(node.execute)) untracked.push('runStage');
    const log = new FileLog();
    log.held = module?.held ?? null;
    return { at: ++clock, log, module, untracked };
  };

  return {
    track<T>(node: TrackedNode, run: () => T): T {
      // A Cache node opens nothing itself: its record is its entry's.
      if (node.moduleId === CACHE_MODULE) return run();
      const known = own(node);
      nodes.set(node.id, known);
      return recordReads(known.log, run);
    },

    forget: (id: string): void => { nodes.delete(id); },

    hit(id: string, manifest: Readonly<Record<string, unknown>>): void {
      const why = Array.isArray(manifest.reads) && manifest.tracking === TRACKING_VERSION ? null : untrackedIn(manifest);
      nodes.set(id, { at: ++clock, entry: {
        reads: (manifest.reads as StoredRead[] | undefined) ?? [],
        untracked: why ? [{ node: id, reason: why }] : (manifest.untracked as Untracked[] | undefined) ?? [],
        covers: (manifest.covers as string[] | undefined) ?? [],
      } });
    },

    /** The first file the entry was made from that is not as it was; null when all are. */
    async changed(manifest: Readonly<Record<string, unknown>>): Promise<string | null> {
      const reads = (manifest.reads as StoredRead[] | undefined) ?? [];
      const same = await Promise.all(reads.map(async (read) => {
        const file = resolve(read.ref);
        if (read.kind === 'content' && read.hash) return (await hashFile(file)) === read.hash;
        const now = look(read.kind, file);
        return !!now && (now.names ? listHash(now.names, read.skip) : now.stamp ? '' : now.hash) === read.hash;
      }));
      return reads[same.indexOf(false)]?.ref ?? null;
    },

    /**
     * What `id` and `cone` read, taken now (before the next cook changes it) and
     * hashed when called. Throws `cache/unstorable` when a file changed after it was read.
     */
    collect(id: string, cone: readonly string[], isCache: boolean): () => Promise<FileRecord> {
      const members = isCache ? [...cone] : [...cone, id];
      const entries = members.map((member) => nodes.get(member)).filter((known) => known && 'entry' in known) as Extract<Known, { entry: unknown }>[];
      const covering = new Map<string, number>();
      for (const known of entries) for (const node of known.entry.covers) covering.set(node, Math.max(covering.get(node) ?? 0, known.at));
      const seen = new Map<string, SeenRead & { from: string; sibling?: boolean }>();
      const stored = new Map<string, StoredRead>();
      const untracked = new Map<string, Untracked>();
      const flag = (node: string, reason: string) => untracked.set(`${node}\0${reason}`, { node, reason });
      const writes = new Set<string>();
      let clash: string | undefined;
      for (const member of members) {
        const known = nodes.get(member);
        // Behind a hit nothing cooked: the entry that was hit speaks for these.
        if ((covering.get(member) ?? 0) > (known?.at ?? 0)) continue;
        if (!known) { flag(member, 'its cook was not followed'); continue; }
        if ('entry' in known) {
          for (const read of known.entry.reads) stored.set(`${read.kind}\0${resolve(read.ref)}`, read);
          for (const item of known.entry.untracked) flag(item.node, item.reason);
          continue;
        }
        for (const reason of known.untracked) flag(member, reason);
        const { log: mine, module } = known;
        for (const [key, read] of module?.held?.reads ?? [])
          if (![mine, module!.loose, module!.kept].some((log) => log?.reads.has(key))) flag(member, `may hold ${refOf(read.file)}, read in another cook`);
        for (const [log, sibling] of [[known.log, false], [known.module?.loose, false], [known.module?.kept, true]] as const) {
          if (!log) continue;
          for (const reason of log.untracked) flag(member, reason);
          for (const file of log.writes) writes.add(file);
          for (const [key, read] of log.reads) {
            const before = seen.get(key);
            if (before && !before.sibling && !sibling && (before.stamp !== read.stamp || before.hash !== read.hash)) clash ??= read.file;
            if (!before || before.sibling) seen.set(key, { ...read, from: member, sibling });
          }
        }
      }
      const written = [...writes];
      const covers = [...new Set([...members, ...entries.flatMap((known) => known.entry.covers)])].sort();
      return async () => {
        const changed = (file: string) => unstorable(`${refOf(file)} changed while the graph was cooking`);
        const reads = new Map<string, StoredRead>();
        await Promise.all([...seen].map(async ([key, read]) => {
          const { file, kind } = read;
          // The run's own output is made from what is already listed.
          if (madeByRun(file, base, root) || written.some((one) => (read.hash === null ? inside(one, file) : one === file))) return;
          if (written.some((one) => one !== file && inside(file, one))) return;
          let hash = read.names ? null : read.hash ?? null;
          let skip: string[] = [];
          if (read.names) {
            skip = [...new Set(written.filter((one) => one !== file && inside(one, file)).map((one) => path.relative(file, one).split(path.sep)[0]!))].sort();
            hash = listHash(read.names, skip);
          } else if (read.stamp) {
            hash = await hashFile(file);
            const now = await fs.stat(file).catch(() => null);
            if (!hash || !now || fileStamp(file, now) !== read.stamp) {
              if (!read.sibling) throw changed(file);
              flag(read.from, `may still hold an older ${refOf(file)}`);
            }
          }
          reads.set(key, { ref: refOf(file), kind, hash, ...(skip.length ? { skip } : {}) });
        }));
        if (clash && ![...writes].includes(clash)) throw changed(clash);
        for (const [key, read] of stored) {
          const other = reads.get(key);
          if (other && other.hash !== read.hash && !other.skip && !read.skip) throw changed(resolve(read.ref));
          reads.set(key, read);
        }
        const record = { tracking: TRACKING_VERSION, reads: [...reads.values()].sort((a, b) => (a.ref < b.ref ? -1 : 1)), untracked: [...untracked.values()], covers };
        if (isCache) nodes.set(id, { at: ++clock, entry: record });
        return record;
      };
    },
  };
}

export function createNodeCacheStore(graphFile: string, options: { limitBytes?: number } = {}): RuntimeCacheStore {
  const limit = options.limitBytes ?? AUTO_CACHE_LIMIT_BYTES;
  const graph = path.resolve(graphFile);
  const base = projectRootOf(graph);
  const root = cacheRoot(graph);
  const known = new Map<string, string>();
  const final = isFinal();
  /** Why a final did not use a node's entry, from its latest read; and the Cache nodes it has told of. */
  const refused = new Map<string, string>();
  const told = new Set<string>();
  /** Cache nodes with nothing stored: the reason is known once the store has tried to keep the new result. */
  const unstored = new Set<string>();
  const tell = (nodeId: string, why: string): void => {
    unstored.delete(nodeId);
    if (told.has(nodeId)) return;
    told.add(nodeId);
    tellFinal(nodeId, why);
  };
  /** Bytes of automatic entries on disk: counted once, then kept by write and trim. */
  let held: number | undefined;
  const entryDirectory = (nodeId: string, key: string): string => path.join(root, safeName(nodeId), key);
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
    const stamp = fileStamp(file, stat);
    let hash = known.get(stamp);
    if (!hash) known.set(stamp, (hash = await sha256File(file)));
    return hash;
  }

  const log = createReadLog({ base, root, resolve, hashFile });

  /** Copies the files a value points at into `files/` and returns the value with those paths made relative. */
  async function detach(value: unknown, directory: string, files: { ref: string; from: string }[], at = ''): Promise<unknown> {
    if (typeof value === 'number' && (!Number.isFinite(value) || Object.is(value, -0))) throw unstorable(`${at || 'value'} is ${Object.is(value, -0) ? '-0' : value}, which JSON cannot hold`);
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

  /** Strings in a value that name a file in the project: those the entry does not copy. */
  async function watching(value: unknown, out: { ref: string; hash: string }[], seen = new Set<string>()): Promise<void> {
    if (typeof value === 'string') {
      if (value.length < 2 || value.length > 1024 || value.includes('\n') || value.startsWith('files/') || seen.has(value)) return;
      seen.add(value);
      const hash = await hashFile(value);
      if (hash) out.push({ ref: value, hash });
    } else if (Array.isArray(value)) for (const item of value) await watching(item, out, seen);
    else if (value && typeof value === 'object') for (const item of Object.values(value)) await watching(item, out, seen);
  }

  /** Every automatic entry with its size and when it was last used. */
  async function automaticEntries(): Promise<{ directory: string; bytes: number; used: number }[]> {
    const found: { directory: string; bytes: number; used: number }[] = [];
    for (const node of await fs.readdir(root).catch(() => [] as string[])) {
      for (const key of await entryKeys(path.join(root, node)).catch(() => [] as string[])) {
        const directory = path.join(root, node, key);
        try {
          const manifest = JSON.parse(await fs.readFile(path.join(directory, 'manifest.json'), 'utf8'));
          if (manifest.engine !== 'auto') continue;
          found.push({ directory, bytes: Number(manifest.bytes) || 0, used: (await fs.stat(path.join(directory, 'manifest.json'))).mtimeMs });
        } catch { /* a half-written entry is not ours to count */ }
      }
    }
    return found;
  }

  function attach(value: unknown, directory: string, refs: ReadonlySet<string>): unknown {
    // Project-relative, like every other file a node names: the image loader reads `/abs` as `abs` inside the project.
    if (typeof value === 'string') return refs.has(value) ? path.relative(base, path.join(directory, value)) : value;
    if (Array.isArray(value)) return value.map((item) => attach(item, directory, refs));
    if (value && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, attach(item, directory, refs)]));
    return value;
  }

  /** Which folder is at the entry's path now: another one once the entry is replaced. */
  async function folderAt(directory: string): Promise<string | null> {
    try {
      const stat = await fs.stat(directory);
      return `${stat.ino}:${stat.birthtimeMs}`;
    } catch {
      return null;
    }
  }

  /** The entry as its files say, or null when one is missing or a file behind it changed. `refuse` hears why, and in a final also turns down an entry with an unknown. */
  async function readEntry(directory: string, refuse?: (why: string) => void): Promise<RuntimeCacheHit | null> {
    let manifest: Record<string, unknown>;
    let value: unknown;
    try {
      manifest = JSON.parse(await fs.readFile(path.join(directory, 'manifest.json'), 'utf8'));
      value = JSON.parse(await fs.readFile(path.join(directory, 'value.json'), 'utf8'));
    } catch {
      return null;
    }
    const unknown = refuse && final ? untrackedIn(manifest) : null;
    if (unknown) {
      refuse!(`its stored result cannot be checked (${unknown})`);
      return null;
    }
    const refs = new Set(((manifest.files as { ref: string }[] | undefined) ?? []).map((file) => file.ref));
    // A file the value names but the entry does not hold (a transient intermediate, a path in the project)
    // must still be the file it was.
    for (const watched of (manifest.watch as { ref: string; hash: string }[] | undefined) ?? [])
      if ((await hashFile(watched.ref)) !== watched.hash) {
        refuse?.(`${watched.ref} changed`);
        return null;
      }
    // An entry whose copied file went missing is a miss, not a broken value.
    for (const ref of refs) if (!(await fs.stat(path.join(directory, ref)).catch(() => null))) return null;
    const changed = await log.changed(manifest);
    if (changed !== null) {
      refuse?.(`${changed} changed`);
      return null;
    }
    const bytes = await bytesIn(directory).catch(() => null);
    return bytes === null ? null : { value: attach(value, directory, refs), manifest, path: directory, bytes };
  }

  /**
   * The entry in place, when it is what would be written now: same value, same
   * files, same record, same notices, and still valid. A reader may hold paths into it.
   */
  async function sameEntry(directory: string, value: unknown, files: readonly { ref: string; from: string }[], record: FileRecord, protect: boolean, notices: unknown): Promise<RuntimeCacheHit | null> {
    const hit = await readEntry(directory);
    if (!hit) return null;
    const { tracking, reads, untracked, covers } = hit.manifest;
    if (JSON.stringify([{ tracking, reads, untracked, covers }, hit.manifest.protected, hit.manifest.notices]) !== JSON.stringify([record, protect, notices])) return null;
    if ((await fs.readFile(path.join(directory, 'value.json'), 'utf8').catch(() => null)) !== JSON.stringify(value)) return null;
    for (const file of files) {
      const hash = await hashFile(file.from);
      if (!hash || hash !== (await hashFile(path.join(directory, file.ref)))) return null;
    }
    return hit;
  }

  return {
    // Fused GPU runs may be a level or two off the ordinary kernels: other pixels, other keys.
    engine: engineStamp() + (process.env.CASCADE_GPU_RUNS === '1' ? ':gpu-runs' : ''),
    ...(final ? {
      finalCooks(nodeId: string, why?: string): string {
        const reason = why ?? refused.get(nodeId);
        if (reason) tell(nodeId, reason);
        else unstored.add(nodeId);
        return reason ?? 'nothing is stored for it';
      },
    } : {}),
    track: log.track,
    touch(nodeId, key) {
      const now = new Date();
      fs.utimes(path.join(entryDirectory(nodeId, key), 'manifest.json'), now, now).catch(() => {});
    },
    async trim() {
      if (held === undefined) held = (await automaticEntries()).reduce((total, entry) => total + entry.bytes, 0);
      if (held <= limit) return;
      // Least recently used first (a hit touches its manifest), down to 90% of the cap.
      const entries = (await automaticEntries()).sort((a, b) => a.used - b.used);
      let total = entries.reduce((sum, entry) => sum + entry.bytes, 0);
      for (const entry of entries) {
        if (total <= limit * 0.9) break;
        await removeEntry(entry.directory);
        total -= entry.bytes;
      }
      held = total;
    },
    digest: async (text) => digestHex(text),
    hashFile,
    async read(nodeId, key): Promise<RuntimeCacheHit | null> {
      const directory = entryDirectory(nodeId, key);
      log.forget(nodeId);
      refused.delete(nodeId);
      // Replaced while it was read: its files may be from two entries, so it is read again.
      for (let turn = 0; turn < 20; turn += 1) {
        await restoreEntry(directory);
        const before = await folderAt(directory);
        const hit = before && (await readEntry(directory, (why) => refused.set(nodeId, why)));
        if ((await folderAt(directory)) !== before) continue;
        if (hit) log.hit(nodeId, hit.manifest);
        return hit || null;
      }
      return null;
    },
    async write(nodeId, key, entry: RuntimeCacheWrite) {
      // Copied before the first await: a trusted value is shared with the next node, which may mutate it while this write runs behind.
      entry = { ...entry, value: plainCopy(entry.value) };
      const cooked = log.collect(nodeId, entry.cone ?? [], entry.manifest.engine !== 'auto');
      const directory = entryDirectory(nodeId, key);
      const staging = stagingFor(directory);
      // An image the run holds in memory is still being written behind: until it is a file the value
      // names nothing on disk, and the entry would keep a path to a transient `.cascade-cache` file.
      await settleProjectImages({ root: base });
      await fs.mkdir(path.join(staging, 'files'), { recursive: true });
      try {
        const files: { ref: string; from: string }[] = [];
        const value = await detach(entry.value, staging, files);
        const record = await cooked();
        // What stands there stays: it may serve runs that are not finals.
        const unknown = final ? untrackedIn({ ...record }) : null;
        if (unknown) throw unstorable(`a final keeps no result it cannot check later (${unknown})`);
        const same = await sameEntry(directory, value, files, record, entry.protect, entry.manifest.notices);
        if (same) {
          await fs.rm(staging, { recursive: true, force: true });
          for (const file of files) if (/\.png$/i.test(file.ref)) await noteCachedCopy(file.from, path.join(directory, file.ref));
          if (unstored.has(nodeId)) tell(nodeId, 'nothing was stored for it yet');
          return { path: directory, bytes: same.bytes, created: String(same.manifest.created), value: same.value };
        }
        const watch: { ref: string; hash: string }[] = [];
        await watching(value, watch);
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
          ...(watch.length ? { watch } : {}),
          ...record,
          protected: entry.protect,
        };
        await fs.writeFile(path.join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2));
        const bytes = await bytesIn(staging);
        // Complete before it is in place: from then on others read it, and may replace it.
        if (entry.manifest.engine === 'auto') await fs.writeFile(path.join(staging, 'manifest.json'), JSON.stringify({ ...manifest, bytes }, null, 2));
        await placeEntry(staging, directory);
        for (const file of files) if (/\.png$/i.test(file.ref)) await noteCachedCopy(file.from, path.join(directory, file.ref));
        // The value handed on is the stored one, so a miss and a hit give downstream identical paths
        // (and a node that records where its input lives sees this entry as its parent either way).
        const stored = attach(value, directory, new Set(files.map((file) => file.ref)));
        if (entry.manifest.engine === 'auto' && held !== undefined) held += bytes;
        if (unstored.has(nodeId)) tell(nodeId, 'nothing was stored for it yet');
        return { path: directory, bytes, created, value: stored };
      } catch (error) {
        if (unstored.has(nodeId)) tell(nodeId, (error as Error).message);
        await fs.rm(staging, { recursive: true, force: true });
        throw error;
      }
    },
  };
}
