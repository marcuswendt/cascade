import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { readdirSync, statSync, type Stats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import type { CascadeAbortSignal, FileCapability } from '@cascade/contracts';

import { writeFileAtomic } from '../../server/src/atomicWrite.js';
import type { ProjectRoot } from '../../server/src/project.js';

/**
 * `files`, for the CLI host — because declaring it used to get you nothing.
 *
 * Reported by a sketch agent on 2026-09-12 while building a new sketch:
 * `FileCapability` is in the contract, `'files'` is valid for the server locus,
 * and `createProjectHost` passed only `shell`, `assets` and `gpu` — so a node
 * with `capabilities: ['files']` ran with `undefined` under `cascade run`.
 *
 * **The damage is not the missing feature, it is what the gap taught authors.**
 * The path that worked was an undeclared `node:fs` import, which is strictly
 * worse than a declared capability: the declaration is the thing `cascade
 * check` and the Definition panel can see. So the system rewarded the invisible
 * version of what it exists to make visible. That is the same family as a
 * number field committing unparseable text and `cascade.core.Camera` being
 * unreachable in Studio — a capability present but not callable, with every
 * other signal green.
 *
 * ## The containment rules are the media route's, deliberately
 *
 * Reads resolve inside the project. **Writes are confined to
 * `.cascade-cache/`**, exactly as `cascade/io` and `server/src/routes/media.ts`
 * confine them, and for the same reason: a node's output is derived data that a
 * re-cook reproduces, and it does not belong beside the source material.
 *
 * Two exceptions, both explicit. A project may declare export folders in
 * cascade.json `"writes"` (`["renders"]`), where a node writes a stably named
 * file such as a ladder's chosen variant; the declaration is the project's,
 * not the graph's. And `files.cache` is a keyed cache under
 * `.cascade-cache/keyed/`: unlike `cascade/io`, whose names carry a content
 * hash so they can never be looked up again, a key finds its entry on the next
 * run. Unlike `cascade/io`, `write` never renames a file either.
 *
 * Relaxing that offline is the tempting mistake. A node must behave identically
 * under both hosts, and a capability that can write anywhere headlessly and
 * nowhere in the page is not one capability — it is two, and the sketch that
 * depends on the generous one stops working in Studio without saying why.
 *
 * Escaping the project with `..` is refused rather than resolved. A graph is a
 * document that can arrive from anywhere, and a `files` capability that reads
 * outside its project is a worse thing to have than no `files` capability.
 * The one exception is the project's own declaration: cascade.json `"reads"`
 * names read-only roots (`["../other/data"]`) that reads may resolve into,
 * through `..` or a symlink. The declaration lives in the project, not in the
 * graph, and writes there are still refused.
 */
/** Where `files.cache` keeps its entries, by key and never renamed. */
const KEYED_DIR = '.cascade-cache/keyed';
const KEY = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/;

export function createNodeFileCapability(project: ProjectRoot): FileCapability {
  /**
   * Containment is `ProjectRoot.resolve`'s job, and it was already doing it.
   *
   * This file briefly carried its own `realpath` walk, added on 2026-09-12
   * after I measured a symlink escaping the project. **The measurement was
   * wrong**: the test supplied a stub `ProjectRoot` whose `resolve` was
   * `path.join`, so it proved a hole in the stub. Against the real one,
   * `server/src/pathSafety.ts` canonicalises the nearest existing ancestor and
   * refuses with *"path escapes root through a symbolic link"* — the same
   * algorithm, written first, and stricter: it also refuses absolute segments.
   *
   * A sketch agent caught it by noticing their agent's symlink was already
   * being refused by a build that predated my change.
   *
   * So the duplicate is gone. A second implementation of a containment rule is
   * worse than none: two of them drift, and the weaker one becomes the way in.
   * What stays here is the rule that is genuinely this capability's — where a
   * node may write.
   */
  const within = (relative: string, what: string): string => {
    try {
      // Reads may also reach `shared/` and the read-only roots the project
      // declares in cascade.json `"reads"`; writes never do.
      const clean = relative.replace(/^\.?\//, '');
      return what === 'writing' ? project.resolve(clean) : project.resolveMedia(clean);
    } catch (error) {
      throw new Error(
        `files: ${what} outside the project is refused — ${relative} (${
          error instanceof Error ? error.message : String(error)
        })`,
      );
    }
  };

  /**
   * `.cascade-cache/`, or a folder the project declares in cascade.json
   * `"writes"` for named exports (`["renders"]`). The path is normalised before
   * the folder test, so `.cascade-cache/../index.cascade` is not a cache path.
   */
  const writable = (relative: string): string => {
    const clean = relative.replace(/^\.?\//, '');
    const full = within(clean, 'writing');
    if (!project.writeFolderOf(clean))
      throw new Error(
        `files: writes are confined to .cascade-cache/ and the folders cascade.json "writes" declares — got ${clean}. A node's output is derived data; declare an export folder such as "writes": ["renders"] to write named files.`,
      );
    return full;
  };

  /** Whole or not at all: render workers share the cache. */
  const writeWhole = (full: string, data: Uint8Array): Promise<void> => writeFileAtomic(full, data, { makeDirectory: true });

  const keyed = (key: string): string => {
    if (typeof key !== 'string' || key.length > 512 || !KEY.test(key))
      throw new Error(`files.cache: key ${JSON.stringify(key)} must be letters, digits, ".", "_" and "-" in "/"-separated parts, each starting with a letter or digit`);
    return within(`${KEYED_DIR}/${key}`, 'writing');
  };

  /**
   * Every operation checks the signal first.
   *
   * A cancelled cook that is already inside a directory walk will otherwise
   * finish it, and the Studio's preemption exists precisely so a superseded
   * cook stops costing something.
   */
  const live = (options: { signal: CascadeAbortSignal }): void => {
    if (options.signal.aborted) throw new Error('files: cancelled');
  };

  return {
    async read(relative, options) {
      live(options);
      const full = within(relative, 'reading');
      noteRead('content', full);
      return new Uint8Array(await fs.readFile(full));
    },

    async write(relative, data, options) {
      live(options);
      const full = writable(relative);
      noteWrite(full);
      await writeWhole(full, data);
    },

    cache: {
      async get(key, options) {
        live(options);
        noteUntracked('files.cache, which another run may have filled');
        try {
          return new Uint8Array(await fs.readFile(keyed(key)));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
          throw error;
        }
      },
      async put(key, data, options) {
        live(options);
        await writeWhole(keyed(key), data);
      },
    },

    async list(relative, options) {
      live(options);
      const full = within(relative, 'listing');
      noteRead('list', full);
      try {
        const entries = await fs.readdir(full, { withFileTypes: true });
        // Names, sorted, directories marked with a trailing slash so a caller
        // can tell them apart without a second call per entry.
        return entries
          .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
          .sort();
      } catch (error) {
        // A directory that is not there lists as empty rather than throwing:
        // `.cascade-cache/` does not exist until something writes to it, and a
        // node asking what is in it before then is not making a mistake.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
    },

    async stat(relative, options) {
      live(options);
      try {
        const full = within(relative, 'reading');
        noteRead('stat', full);
        const stats = await fs.stat(full);
        return { size: stats.size, modifiedAt: stats.mtimeMs };
      } catch (error) {
        // `null` for absent, which is what the contract's `| null` is for — a
        // node asking whether a file exists should not have to catch.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    },
  };
}

// ---- which files a node read while it cooked ----
//
// Kept so a stored result can be checked against them: `nodeCacheStore.ts` puts
// the list on the entry as `reads`. Two doors lead here: the host's own helpers
// (above, `nodeAssets`, `headlessIo`) call `noteRead`, and a project node's
// `node:fs` import is a recording copy (`fileReads.ts`, loaded only to compile).
// What neither can see is named in `untracked`, with the reason. When unsure it
// is named: a wrong "tracked" would hand back an old picture.

/** What was asked of a path: its bytes, the names in it, its size and time, or only whether it is there. */
export type ReadKind = 'content' | 'list' | 'stat' | 'exists';

/** One line of `manifest.reads`. `hash` null: there was nothing at that path. `skip`: names in a listing the run itself wrote. */
export interface StoredRead { ref: string; kind: ReadKind; hash: string | null; skip?: string[] }
export interface Untracked { node: string; reason: string }

export interface SeenRead { file: string; kind: ReadKind; hash?: string | null; stamp?: string; names?: string[] }

/** What one cook, or one module over its life, did with files. */
export class FileLog {
  readonly reads = new Map<string, SeenRead>();
  readonly writes = new Set<string>();
  readonly untracked = new Set<string>();
  /** Of a module whose tables could hold a file: what each of its cooks read, whichever door it came through. */
  held: FileLog | null = null;

  read(kind: ReadKind, file: string): void {
    const seen = look(kind, file);
    if (!seen) this.untracked.add(`reads ${file}, which is not a plain file`);
    else {
      this.reads.set(`${seen.kind}\0${file}`, seen);
      this.held?.reads.set(`${seen.kind}\0${file}`, seen);
    }
  }

  write(file: string): void {
    // Own output, unless its old bytes went into the new ones.
    if (this.reads.get(`content\0${file}`)?.stamp && !this.writes.has(file)) this.untracked.add(`reads and then rewrites ${file}`);
    this.writes.add(file);
  }
}

/** What a module's compiled code can do, and what it read outside any one cook. */
export interface ModuleReads {
  /** Read while the module loaded, or in work no cook owns. */
  readonly loose: FileLog;
  /** Everything any of its nodes read, for a module that can keep a file in a variable between cooks. */
  readonly kept: FileLog | null;
  /** The same for a module that only might (a table, an object): never counted as read, only named when it could matter. */
  readonly held: FileLog | null;
  /** Calls `runStage`, itself or in a helper. */
  readonly stage: boolean;
  readonly untracked: readonly string[];
}

const current = new AsyncLocalStorage<FileLog>();
const modules = new WeakMap<object, ModuleReads>();

/** The log of the cook this code runs in. */
export const currentLog = (): FileLog | undefined => current.getStore();
export const recordReads = <T>(log: FileLog, run: () => T): T => current.run(log, run);
export const setModuleReads = (execute: object, reads: ModuleReads): void => {
  modules.set(execute, reads);
  // Where `callsStage` looks: a wrapped or bundled execute does not show it in its own text.
  if (reads.stage) Object.defineProperty(execute, 'callsStage', { value: true, configurable: true });
};
export const moduleReads = (execute: object): ModuleReads | undefined => modules.get(execute);

export const noteRead = (kind: ReadKind, file: string): void => current.getStore()?.read(kind, path.resolve(file));
const noteWrite = (file: string): void => current.getStore()?.write(path.resolve(file));
export const noteUntracked = (reason: string): void => { current.getStore()?.untracked.add(reason); };

export const SVG_REASON = 'an SVG, which may hold text in an installed font or name other files';
/** An SVG, plain or gzipped: a picture made of text, not of pixels. */
export function isMarkup(bytes: Uint8Array): boolean {
  let at = bytes[0] === 0xef && bytes[1] === 0xbb ? 3 : 0;
  while (at < bytes.length && (bytes[at] === 32 || (bytes[at]! >= 9 && bytes[at]! <= 13))) at += 1;
  const pair = (bytes[0]! << 8) | bytes[1]!;
  return bytes[at] === 0x3c || pair === 0x1f8b || pair === 0xfeff || pair === 0xfffe || pair === 0x3c00 || pair === 0x003c;
}

export const fileStamp = (file: string, stat: Stats): string => `${file}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;

/** The names in a folder as one hash, less those in `skip`. */
export const listHash = (names: readonly string[], skip: readonly string[] = []): string =>
  createHash('sha256').update(names.filter((name) => !skip.includes(name.replace(/\/$/, ''))).sort().join('\n')).digest('hex').slice(0, 32);

/** A path as it is now; `null` when it cannot be tracked. Content is hashed later, by the store, if the stamp still holds. */
export function look(kind: ReadKind, file: string): SeenRead | null {
  let stat: Stats;
  try { stat = statSync(file); } catch { return { file, kind, hash: null }; }
  if (kind === 'exists') return { file, kind, hash: 'there' };
  if (kind === 'list' && stat.isDirectory()) {
    try { return { file, kind, names: readdirSync(file, { withFileTypes: true }).map((item) => item.name + (item.isDirectory() ? '/' : '')) }; } catch { return null; }
  }
  // A folder's own time changes with everything put in it: that it is a folder is what a node asks.
  if (stat.isDirectory()) return { file, kind: 'stat', hash: 'folder' };
  if (!stat.isFile()) return null;
  return kind === 'content' ? { file, kind, stamp: fileStamp(file, stat) } : { file, kind: 'stat', hash: `${stat.size}:${stat.mtimeMs}` };
}
