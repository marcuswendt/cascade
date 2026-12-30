/**
 * The files behind one graph's stored results: what each node read at its
 * latest cook, gathered for an entry over the node and everything before it.
 * `nodeCacheStore.ts` writes the answer on the entry and asks `holds` on a hit.
 */
import { CACHE_MODULE } from '../../packages/runtime/src/nodeCache.js';
import { callsStage } from '../../packages/runtime/src/autoCache.js';
import path from 'node:path';
import { FileLog, fileStamp, listHash, look, moduleReads, recordReads, type ModuleReads, type SeenRead, type StoredRead, type Untracked } from './fileReads.js';
import { stat } from 'node:fs/promises';

/** What an entry says of its files. An entry without `reads` is older than this and counts as untracked. */
interface FileRecord { reads: StoredRead[]; untracked: Untracked[]; covers: string[] }

type Known =
  | { readonly at: number; readonly log: FileLog; readonly module: ModuleReads | undefined; readonly untracked: readonly string[] }
  | { readonly at: number; readonly entry: FileRecord };

/** Why a stored result may depend on something no one watched; null when every file behind it is in `reads`. */
export function untrackedIn(manifest: Readonly<Record<string, unknown>>): string | null {
  if (!Array.isArray(manifest.reads)) return 'stored before file reads were recorded';
  const [first] = (manifest.untracked as Untracked[] | undefined) ?? [];
  return first ? `${first.node}: ${first.reason}` : null;
}

/** A path the run made: intermediates named by their content, and copies inside this graph's own cache. */
const madeByRun = (file: string, base: string, root: string): boolean =>
  file.includes(`${path.sep}${path.basename(root)}${path.sep}`) ||
  (file.startsWith(path.join(base, '.cascade-cache') + path.sep) && /\.[0-9a-f]{12}(?:\.[^/\\]*)?$/.test(path.basename(file)));

/** `file` is `folder` or in it. */
const inside = (file: string, folder: string): boolean => file === folder || file.startsWith(folder + path.sep);

export function createReadLog({ base, root, resolve, hashFile }: { base: string; root: string; resolve(ref: string): string; hashFile(ref: string): Promise<string | null> }) {
  const nodes = new Map<string, Known>();
  let clock = 0;
  const refOf = (file: string): string => (inside(file, base) ? path.relative(base, file) || '.' : file);

  const own = (id: string, node: { moduleId: string; capabilities: readonly string[]; execute?: object }): Extract<Known, { log: unknown }> => {
    const module = node.execute && moduleReads(node.execute);
    const untracked = [...node.capabilities.filter((name) => name !== 'assets' && name !== 'files').map((name) => `the ${name} capability`), ...(module?.untracked ?? [])];
    if (node.moduleId.startsWith('cascade.gen.')) untracked.push('the network');
    if (node.execute && callsStage(node.execute)) untracked.push('runStage');
    return { at: ++clock, log: new FileLog(), module, untracked };
  };

  return {
    track<T>(node: { id: string; moduleId: string; capabilities: readonly string[]; execute?: object }, run: () => T): T {
      // A Cache node opens nothing itself: its record is its entry's.
      if (node.moduleId === CACHE_MODULE) return run();
      const known = own(node.id, node);
      nodes.set(node.id, known);
      return recordReads(known.log, run);
    },

    forget: (id: string): void => { nodes.delete(id); },

    hit(id: string, manifest: Readonly<Record<string, unknown>>): void {
      const why = Array.isArray(manifest.reads) ? null : untrackedIn(manifest);
      nodes.set(id, { at: ++clock, entry: {
        reads: (manifest.reads as StoredRead[] | undefined) ?? [],
        untracked: why ? [{ node: id, reason: why }] : (manifest.untracked as Untracked[] | undefined) ?? [],
        covers: (manifest.covers as string[] | undefined) ?? [],
      } });
    },

    /** Every file the entry was made from is as it was. */
    async holds(manifest: Readonly<Record<string, unknown>>): Promise<boolean> {
      const same = await Promise.all(((manifest.reads as StoredRead[] | undefined) ?? []).map(async (read) => {
        const file = resolve(read.ref);
        if (read.kind === 'content' && read.hash) return (await hashFile(file)) === read.hash;
        const now = look(read.kind, file);
        return !!now && (now.names ? listHash(now.names, read.skip) : now.stamp ? '' : now.hash) === read.hash;
      }));
      return same.every(Boolean);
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
        const changed = (file: string) => Object.assign(new Error(`${refOf(file)} changed while the graph was cooking`), { code: 'cache/unstorable' });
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
            const now = await stat(file).catch(() => null);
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
        const record = { reads: [...reads.values()].sort((a, b) => (a.ref < b.ref ? -1 : 1)), untracked: [...untracked.values()], covers };
        if (isCache) nodes.set(id, { at: ++clock, entry: record });
        return record;
      };
    },
  };
}
