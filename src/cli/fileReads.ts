/**
 * Which files a node read while it cooked, so a stored result can be checked
 * against them (`nodeCacheStore.ts` keeps the list on the entry as `reads`).
 *
 * Two doors lead here: the host's own helpers (`nodeFiles`, `nodeAssets`,
 * `headlessIo`) call `noteRead`, and a project node's `node:fs` import is
 * replaced by a recording copy (`recordingFs`, put in by `fsRecorder`).
 * What neither can see is named in `untracked`, with the reason. When unsure
 * it is named: a wrong "tracked" would hand back an old picture.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import nodeFs, { existsSync, readdirSync, statSync, type Stats } from 'node:fs';
import { isBuiltin } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Metafile, Plugin } from 'esbuild';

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

  read(kind: ReadKind, file: string): void {
    const seen = look(kind, file);
    if (!seen) this.untracked.add(`reads ${file}, which is not a plain file`);
    else this.reads.set(`${seen.kind}\0${file}`, seen);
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
  readonly untracked: readonly string[];
}

const current = new AsyncLocalStorage<FileLog>();
const modules = new WeakMap<object, ModuleReads>();

export const recordReads = <T>(log: FileLog, run: () => T): T => current.run(log, run);
export const setModuleReads = (execute: object, reads: ModuleReads): void => { modules.set(execute, reads); };
export const moduleReads = (execute: object): ModuleReads | undefined => modules.get(execute);

export const noteRead = (kind: ReadKind, file: string): void => current.getStore()?.read(kind, path.resolve(file));
export const noteWrite = (file: string): void => current.getStore()?.write(path.resolve(file));
export const noteUntracked = (reason: string): void => { current.getStore()?.untracked.add(reason); };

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

// ---- node:fs, recording ----

const HOOK = Symbol.for('cascade.recordingFs');
type Fs = Record<string, any>;
const READS: Record<string, ReadKind> = {
  readFile: 'content', createReadStream: 'content', openAsBlob: 'content', readdir: 'list', opendir: 'list',
  stat: 'stat', lstat: 'stat', readlink: 'stat', access: 'exists', exists: 'exists', realpath: 'exists',
};
const WRITES = ['writeFile', 'appendFile', 'createWriteStream', 'unlink', 'rm', 'rmdir', 'truncate', 'symlink', 'link', 'utimes', 'chmod'];
const UNSEEN = ['cp', 'glob', 'watch', 'watchFile', 'statfs', 'ReadStream', 'FileReadStream'];

/** `node:fs` for one compiled module: the same functions, each saying what it touches first. */
function recordingFs(owner: ModuleReads): Fs {
  const logs = (): FileLog[] => {
    const log = current.getStore();
    return log ? [log, ...(owner.kept ? [owner.kept] : [])] : [owner.loose];
  };
  const name = (target: unknown): string | null => {
    try { return typeof target === 'string' ? path.resolve(target) : target instanceof URL ? fileURLToPath(target) : Buffer.isBuffer(target) ? path.resolve(String(target)) : null; }
    catch { return null; }
  };
  const read = (kind: ReadKind, target: unknown) => { const file = name(target); if (file) for (const log of logs()) log.read(kind, file); };
  const write = (target: unknown) => { const file = name(target); if (file) for (const log of logs()) log.write(file); };
  const unseen = (reason: string) => { for (const log of logs()) log.untracked.add(reason); };
  const say: Record<string, (...args: any[]) => void> = {
    ...Object.fromEntries(Object.entries(READS).map(([method, kind]) => [method, (target: unknown, options?: { recursive?: boolean }) => {
      read(kind, target);
      if (kind === 'list' && options?.recursive) unseen(`fs.${method} through every subfolder`);
    }])),
    ...Object.fromEntries(WRITES.map((method) => [method, (target: unknown, second?: unknown) => write(method === 'symlink' || method === 'link' ? second : target)])),
    ...Object.fromEntries(UNSEEN.map((method) => [method, () => unseen(`fs.${method}`)])),
    // Making sure a folder is there says nothing of what was in it: only a new one is the node's own.
    mkdir: (target) => { const folder = name(target); if (folder && !existsSync(folder)) write(folder); },
    copyFile: (from, to) => { read('content', from); write(to); },
    rename: (from, to) => { write(from); write(to); },
    open: (target, flags) => {
      const how = typeof flags === 'string' ? flags : typeof flags === 'number' ? (flags & 3 ? 'r+' : 'r') : 'r';
      if (/r|\+/.test(how) && !how.startsWith('w')) read('content', target);
      if (how !== 'r' && how !== 'rs') write(target);
    },
  };
  const wrap = (real: Fs): Fs => {
    const out: Fs = {};
    for (const key of Object.keys(real)) {
      const note = say[key] ?? say[key.replace(/Sync$/, '')];
      const method = real[key];
      if (!note || typeof method !== 'function') { out[key] = method; continue; }
      const wrapped = function (this: unknown, ...args: unknown[]) {
        note(...args);
        return new.target ? Reflect.construct(method, args) : Reflect.apply(method, real, args);
      } as Fs & ((...args: unknown[]) => unknown);
      if (method[promisify.custom]) Object.defineProperty(wrapped, promisify.custom, { value: (...args: unknown[]) => { note(...args); return method[promisify.custom](...args); } });
      if (method.native) wrapped.native = (...args: unknown[]) => { note(...args); return method.native(...args); };
      out[key] = wrapped;
    }
    // A temporary folder is the node's own, with everything in it.
    const made = (folder: string) => { write(folder); return folder; };
    if (real.mkdtempSync) out.mkdtempSync = (...args: unknown[]) => made(real.mkdtempSync(...args));
    out.mkdtemp = real.promises
      ? (...args: any[]) => { const done = args.pop(); real.mkdtemp(...args, (error: unknown, folder: string) => done(error, error ? folder : made(folder))); }
      : async (...args: unknown[]) => made(await real.mkdtemp(...args));
    return out;
  };
  return { ...wrap(nodeFs as Fs), promises: wrap(nodeFs.promises as Fs) };
}

const owners = new Map<string, Fs>();
(globalThis as Record<symbol, unknown>)[HOOK] = (id: string): Fs => owners.get(id) ?? owners.get(id.split('?')[0]!) ?? nodeFs;

/** Puts the recording copy in place of `node:fs` in a node's bundle; the bundle finds its own by its address. */
export function fsRecorder(): Plugin {
  const text = (from: string, names: string[], pick: string) =>
    `import real from '${from}';\nconst fs = (globalThis[Symbol.for('cascade.recordingFs')]?.(import.meta.url) ?? { promises: real, ...real })${pick};\nexport default fs;\nexport const { ${names.join(', ')} } = fs;\n`;
  return {
    name: 'cascade-fs-recorder',
    setup(builder) {
      builder.onResolve({ filter: /^(?:node:)?fs(?:\/promises)?$/ }, (args) =>
        args.namespace === 'cascade-fs' ? { path: args.path, external: true } : { path: args.path.replace(/^node:/, ''), namespace: 'cascade-fs' });
      builder.onLoad({ filter: /.*/, namespace: 'cascade-fs' }, (args) => ({
        contents: args.path === 'fs' ? text('node:fs', Object.keys(nodeFs).filter((key) => key !== 'default'), '') : text('node:fs/promises', Object.keys(nodeFs.promises), '.promises'),
        loader: 'js',
      }));
    },
  };
}

// ---- what a bundle can reach besides node:fs ----

/** Node's modules that open nothing by themselves. `fs` is the recording copy's own import. */
const QUIET = new Set(['fs', 'fs/promises', 'path', 'path/posix', 'url', 'crypto', 'util', 'buffer', 'events', 'stream', 'stream/promises', 'zlib', 'assert', 'assert/strict', 'string_decoder', 'timers', 'timers/promises', 'perf_hooks', 'async_hooks', 'querystring', 'punycode']);
const GLOBALS: readonly [RegExp, string][] = [
  [/\bprocess\b/, 'process (environment, arguments, working folder)'],
  [/\b(?:fetch|WebSocket|EventSource|XMLHttpRequest)\b/, 'the network'],
  [/\bimport\s*\(/, 'a dynamic import'],
  [/\b(?:require|__require)\b/, 'require'],
  [/\b(?:eval|Function)\s*\(|\bglobalThis\s*\[/, 'code made while it runs'],
];
/** A top-level variable that can hold what an earlier cook read; a number, text, pattern, function or table cannot. */
const HOLDER = /^(?:var|let) (?!definition\b)[\w$]+(?:;|,| = (?!-?\d|["'`/]|async\b|function\b|class\b|\[.|\(.*=>|[\w$]+ =>))/m;

/** Reads a finished bundle and registers it under `id`, the address it is imported from, before it is imported. `trusted`: files whose reads go through the host. */
export function watchBundle(id: string, bundle: string, metafile: Metafile, trusted: (file: string) => boolean): ModuleReads {
  const untracked = new Set<string>();
  for (const built of Object.values(metafile.outputs))
    for (const { path: name, external, kind } of built.imports) {
      if (kind === 'dynamic-import') untracked.add('a dynamic import');
      if (!external) continue;
      if (!isBuiltin(name)) untracked.add(`the package ${name}`);
      else if (!QUIET.has(name.replace(/^node:/, ''))) untracked.add(`node:${name.replace(/^node:/, '')}`);
    }
  // The bundle carries no comments but its file headings, so each part can be told apart.
  let skip = false;
  const own = bundle.split('\n').filter((line) => {
    if (line.startsWith('// ') && line.slice(3) in metafile.inputs) skip = line.startsWith('// cascade-fs:') || trusted(line.slice(3));
    return !skip && !line.startsWith('//');
  }).join('\n');
  for (const [pattern, reason] of GLOBALS) if (pattern.test(own)) untracked.add(reason);
  const reads: ModuleReads = { loose: new FileLog(), kept: HOLDER.test(own) ? new FileLog() : null, untracked: [...untracked] };
  const recording = recordingFs(reads);
  owners.set(id, recording);
  // A loader that drops the query (Vite's, in tests) still finds the newest.
  owners.set(id.split('?')[0]!, recording);
  return reads;
}
