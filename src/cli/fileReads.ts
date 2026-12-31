/**
 * The recording `node:fs` a project node is compiled with, and what its bundle
 * can reach besides. The records themselves are in `nodeFiles.ts`; this file is
 * imported only when a node is compiled, so a run without one never loads it.
 */
import nodeFs, { existsSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Metafile, Plugin } from 'esbuild';
import type TypeScript from 'typescript';
import { moduleState } from './moduleState.js';
import { currentLog, FileLog, type ModuleReads, type ReadKind } from './nodeFiles.js';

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
    const log = currentLog();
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
  // Read bare too (`const { random } = Math`), so an alias is seen where it is made.
  [/\bMath\b(?!\s*\.\s*(?!random\b)\w)/, 'Math.random'],
  [/\b(?:randomUUID|getRandomValues|randomBytes|randomInt|randomFill\w*|generateKey\w*|webcrypto)\b/, 'random numbers'],
  // `new Date(value)`, `Date.UTC` and `Date.parse` say nothing of now; `Date(value)` does.
  [/(?<!\bnew |\binstanceof )\bDate\b(?!\.(?:UTC|parse)\b)|\bnew Date\b(?!\(\s*[^\s).])/, 'the clock'],
  [/\bperformance\b/, 'the clock'],
  [/\bIntl\b|\.toLocale[A-Z]/, 'the language and time zone of this machine'],
  [/\bglobalThis\b(?!\??\.(?:OffscreenCanvas|Image|ImageData|Path2D|DOMMatrix|DOMPoint|DOMRect|createImageBitmap|Buffer|structuredClone|Blob|URL|TextEncoder|TextDecoder)\b)|\bglobal\./, 'a global variable, which another cook may have set'],
];
const STAGE = /\brunStage\b/;
/**
 * A top-level variable that can hold what an earlier cook read, closely enough
 * that its files count as this node's own. The wider question, whether any
 * table or object could, is `moduleState`'s: that one only flags.
 */
const HOLDER = /^(?:var|let) (?!definition\b)[\w$]+(?:;|,| = (?!-?\d|["'`/]|async\b|function\b|class\b|\[.|\(.*=>|[\w$]+ =>))/m;

/** Reads a finished bundle and registers it under `id`, the address it is imported from, before it is imported. `trusted`: files whose reads go through the host. */
export function watchBundle(id: string, bundle: string, metafile: Metafile, trusted: (file: string) => boolean, ts: typeof TypeScript): ModuleReads {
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
  const stage = STAGE.test(own);
  if (stage) untracked.add('runStage');
  const { changes, holds } = moduleState(own, ts);
  if (changes) untracked.add(`${changes}, a module variable that can change between cooks`);
  const reads: ModuleReads = { loose: new FileLog(), kept: HOLDER.test(own) ? new FileLog() : null, held: holds ? new FileLog() : null, stage, untracked: [...untracked] };
  const recording = recordingFs(reads);
  owners.set(id, recording);
  // A loader that drops the query (Vite's, in tests) still finds the newest.
  owners.set(id.split('?')[0]!, recording);
  return reads;
}
