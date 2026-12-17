import express from 'express';
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import zlib from 'zlib';
import type { IncomingMessage, ServerResponse } from 'http';

/**
 * How Studio's own files reach the browser: cross-origin isolated, and
 * compressed (brotli or gzip, cached on disk by content).
 *
 * Isolation (COOP same-origin + COEP) is what lets the page use
 * SharedArrayBuffer, which wasm-vips needs; without it every Studio cook runs
 * on the JS kernels (8 MP, six nodes, cold: 7.9 s against 2.7 s). The browser
 * grants it only in a secure context (https or localhost), so over plain http
 * on a LAN or tailnet address the same headers change nothing and the JS
 * kernels keep answering.
 */
export type StudioIsolation = 'require-corp' | 'credentialless' | 'off';

/**
 * `CASCADE_STUDIO_ISOLATION`: `off` (also `0`, `false`, `no`) sends no
 * isolation headers; `credentialless` uses the COEP value that lets a page load
 * cross-origin resources without CORP (Chrome and Firefox; Safari ignores it,
 * so isolation is lost there); anything else is `require-corp`, which every
 * browser honours. Studio itself loads nothing cross-origin without CORS.
 */
export function isolationFromEnv(env: NodeJS.ProcessEnv = process.env): StudioIsolation {
  const value = (env.CASCADE_STUDIO_ISOLATION ?? '').trim().toLowerCase();
  if (['off', '0', 'false', 'no'].includes(value)) return 'off';
  return value === 'credentialless' ? 'credentialless' : 'require-corp';
}

/**
 * Sets the isolation headers on every response (HTML, JS, wasm, workers,
 * assets, API alike: a worker or an embedded document needs its own).
 * `Cross-Origin-Resource-Policy: cross-origin` goes on everything but /api, so
 * an isolated parent (the Cairn tab) may embed Studio; API answers stay
 * same-origin only.
 */
export function isolationHeaders(mode: StudioIsolation): express.RequestHandler {
  return (req, res, next) => {
    if (mode !== 'off') {
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
      res.setHeader('Cross-Origin-Embedder-Policy', mode);
      if (!req.path.startsWith('/api')) res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    }
    next();
  };
}

/** What is worth compressing (1 KB and up). */
export const COMPRESSIBLE = /\.(?:wasm|js|mjs|css|svg|json)$/;

const TYPES: Readonly<Record<string, string>> = {
  '.wasm': 'application/wasm',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};
const contentType = (file: string): string | undefined => TYPES[path.extname(file)];

/**
 * Compression at serve time, cached on disk.
 *
 * The build used to write a `.br` and `.gz` beside every file (scripts/
 * precompress.mjs), which put three copies of Studio in the npm package. Now
 * the server compresses each file in the background and keeps the result in a
 * cache keyed by a hash of the file's bytes and the settings: an unchanged
 * file is never compressed twice, a new build or package version simply
 * misses, and two installs share entries. `warm()` compresses everything at
 * server start, largest first, so by the time a browser asks the answer is
 * usually on disk. Until then (or with the cache off) the file goes out as is:
 * brotli 11 on a 7 MB worker takes seconds, too long to hold a request for.
 *
 * Cache: $CASCADE_COMPRESS_CACHE, else $XDG_CACHE_HOME/cascade/compressed, else
 * ~/.cache/cascade/compressed; `off` disables it. Entries are checked once per
 * process (they must decompress to the file) and removed after 14 days unused.
 */
const MIN_BYTES = 1024;
const RECIPE = `compress 1; brotli q11 lgwin24 sizehint; gzip 9; zlib ${process.versions.zlib}; brotli ${process.versions.brotli}`;
const KEEP_MS = 14 * 24 * 3600 * 1000;
const brotliCompress = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

export type Encoding = 'br' | 'gz';
const HEADER: Readonly<Record<Encoding, string>> = { br: 'br', gz: 'gzip' };

export function compressCacheDir(env: NodeJS.ProcessEnv = process.env): string | null {
  const setting = env.CASCADE_COMPRESS_CACHE?.trim();
  if (setting === 'off') return null;
  if (setting) return path.resolve(setting);
  const base = env.XDG_CACHE_HOME?.trim() || path.join(os.homedir(), '.cache');
  return path.join(base, 'cascade', 'compressed');
}

export class CompressionCache {
  /** Content key per file, so a request does not rehash; invalidated by size or mtime. */
  private readonly keys = new Map<string, { size: number; mtimeMs: number; key: string }>();
  private readonly verified = new Set<string>();
  private readonly pending = new Map<string, Promise<void>>();
  private queue: string[] = [];
  private running = 0;
  private stopped = false;
  /** Files compressed (not taken from the cache) by this instance. */
  compressed = 0;

  constructor(readonly dir: string | null = compressCacheDir(), private readonly concurrency = 2) {}

  private keyFor(file: string): string | null {
    let stat: fs.Stats;
    try { stat = fs.statSync(file); } catch { return null; }
    if (!stat.isFile() || stat.size < MIN_BYTES) return null;
    const known = this.keys.get(file);
    if (known && known.size === stat.size && known.mtimeMs === stat.mtimeMs) return known.key;
    const key = createHash('sha256').update(RECIPE).update('\0').update(fs.readFileSync(file)).digest('hex');
    this.keys.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, key });
    return key;
  }

  private entry(key: string, encoding: Encoding): string {
    return path.join(this.dir!, key.slice(0, 2), `${key}.${encoding}`);
  }

  private sound(entry: string, encoding: Encoding, file: string): boolean {
    if (this.verified.has(entry)) return true;
    try {
      const data = fs.readFileSync(entry);
      // Empty marks "compression did not help": sound, and served as is.
      const ok = data.length === 0 || (encoding === 'br' ? zlib.brotliDecompressSync(data) : zlib.gunzipSync(data)).equals(fs.readFileSync(file));
      if (ok) this.verified.add(entry);
      return ok;
    } catch {
      return false;
    }
  }

  /**
   * The cached copy of `file` in the first acceptable encoding, or null: not
   * cached yet (compression is queued), not worth compressing, or cache off.
   */
  lookup(file: string, accepted: readonly Encoding[]): { path: string; encoding: Encoding; size: number } | null {
    if (!this.dir || accepted.length === 0 || !COMPRESSIBLE.test(file)) return null;
    const key = this.keyFor(file);
    if (!key) return null;
    let missing = false;
    for (const encoding of accepted) {
      const entry = this.entry(key, encoding);
      let size: number;
      try { size = fs.statSync(entry).size; } catch { missing = true; continue; }
      if (!this.sound(entry, encoding, file)) { missing = true; continue; }
      if (size === 0) return null;
      const now = new Date();
      try { fs.utimesSync(entry, now, now); } catch { /* a read-only cache still serves */ }
      return { path: entry, encoding, size };
    }
    if (missing) this.enqueue(file);
    return null;
  }

  /** Queues a file for background compression (once). */
  enqueue(file: string): void {
    if (!this.dir || this.stopped || this.pending.has(file) || this.queue.includes(file)) return;
    this.queue.push(file);
    this.pump();
  }

  private pump(): void {
    while (!this.stopped && this.running < this.concurrency && this.queue.length > 0) {
      const file = this.queue.shift()!;
      this.running += 1;
      const job = this.compress(file).catch(() => {}).finally(() => {
        this.running -= 1;
        this.pending.delete(file);
        this.pump();
      });
      this.pending.set(file, job);
    }
  }

  /** Compresses one file into the cache, unless both entries are there and sound. */
  async compress(file: string): Promise<void> {
    if (!this.dir) return;
    const key = this.keyFor(file);
    if (!key) return;
    const entries = (['br', 'gz'] as const).map((encoding) => [encoding, this.entry(key, encoding)] as const);
    if (entries.every(([encoding, entry]) => fs.existsSync(entry) && this.sound(entry, encoding, file))) return;
    const bytes = await fs.promises.readFile(file);
    const [br, gz] = await Promise.all([
      brotliCompress(bytes, {
        params: {
          [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
          [zlib.constants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
          [zlib.constants.BROTLI_PARAM_LGWIN]: 24,
        },
      }),
      gzip(bytes, { level: 9 }),
    ]);
    for (const [encoding, entry] of entries) {
      const data = encoding === 'br' ? br : gz;
      await fs.promises.mkdir(path.dirname(entry), { recursive: true });
      const temporary = `${entry}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
      await fs.promises.writeFile(temporary, data.length < bytes.length ? data : Buffer.alloc(0));
      await fs.promises.rename(temporary, entry);
      this.verified.add(entry);
    }
    this.compressed += 1;
  }

  /** Queues every compressible file under `roots` (folders, or single files), largest first, and prunes stale entries. Resolves when done. */
  warm(roots: readonly string[]): Promise<void> {
    if (!this.dir) return Promise.resolve();
    const files: Array<[string, number]> = [];
    const walk = (dir: string) => {
      let entries: fs.Dirent[];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (COMPRESSIBLE.test(entry.name)) {
          try { const size = fs.statSync(full).size; if (size >= MIN_BYTES) files.push([full, size]); } catch { /* gone */ }
        }
      }
    };
    for (const root of roots) {
      let stat: fs.Stats;
      try { stat = fs.statSync(root); } catch { continue; }
      if (stat.isDirectory()) walk(root);
      else if (COMPRESSIBLE.test(root) && stat.size >= MIN_BYTES) files.push([root, stat.size]);
    }
    files.sort((a, b) => b[1] - a[1]);
    for (const [file] of files) this.enqueue(file);
    this.prune();
    return this.idle();
  }

  /** Resolves when nothing is queued or running. */
  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.all(this.pending.values());
  }

  /** Drops queued work; the files in flight finish. */
  stop(): void {
    this.stopped = true;
    this.queue = [];
  }

  private prune(): void {
    if (!this.dir) return;
    const cutoff = Date.now() - KEEP_MS;
    try {
      for (const shard of fs.readdirSync(this.dir)) {
        const folder = path.join(this.dir, shard);
        if (!fs.statSync(folder).isDirectory()) continue;
        for (const name of fs.readdirSync(folder)) {
          const file = path.join(folder, name);
          if (fs.statSync(file).mtimeMs < cutoff) fs.rmSync(file, { force: true });
        }
      }
    } catch {
      // Housekeeping only.
    }
  }
}

/** The encodings an Accept-Encoding header allows, brotli first. */
export function acceptedEncodings(header: string | string[] | undefined): Encoding[] {
  const accepted = String(header ?? '');
  return (['br', 'gz'] as const).filter((encoding) => new RegExp(`(?:^|[\\s,])${HEADER[encoding]}\\s*(?:;|,|$)`, 'i').test(accepted));
}

/**
 * Sends the cached compressed copy of `file` when there is one the browser
 * accepts, under the original Content-Type (a `.wasm` stays
 * `application/wasm` and still compiles while it streams). False when it sent
 * nothing, and the caller serves the file as is.
 */
export function sendCompressed(cache: CompressionCache, req: IncomingMessage, res: ServerResponse, file: string, type = contentType(file)): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  if (COMPRESSIBLE.test(file)) res.setHeader('Vary', 'Accept-Encoding');
  const hit = cache.lookup(file, acceptedEncodings(req.headers['accept-encoding']));
  if (!hit) return false;
  res.setHeader('Content-Encoding', HEADER[hit.encoding]);
  if (type) res.setHeader('Content-Type', type);
  res.setHeader('Content-Length', String(hit.size));
  if (req.method === 'HEAD') { res.end(); return true; }
  fs.createReadStream(hit.path).on('error', () => res.destroy()).pipe(res);
  return true;
}

/** Studio's dist files from the compression cache when it has them; anything else falls through to the static handler. */
export function compressedStatic(root: string, cache: CompressionCache, cacheControl: (file: string) => string): express.RequestHandler {
  const absoluteRoot = path.resolve(root);
  return (req, res, next) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !COMPRESSIBLE.test(req.path)) return next();
    let decoded: string;
    try { decoded = decodeURIComponent(req.path); } catch { return next(); }
    const file = path.join(absoluteRoot, decoded);
    if (!file.startsWith(absoluteRoot + path.sep)) return next();
    res.setHeader('Cache-Control', cacheControl(file));
    if (!sendCompressed(cache, req, res, file)) next();
  };
}
