#!/usr/bin/env node
/**
 * Writes `<file>.br` and `<file>.gz` next to Studio's wasm, JS, CSS, SVG and
 * JSON files (1 KB and up) in a built dist, which the Studio server serves
 * when the browser accepts them (server/src/studioStatic.ts). The vips wasm is
 * 5.15 MB raw and 1.61 MB brotli. A sibling is kept only if it is smaller.
 *
 * Compression was 30 of a 43 s build (Round 11, 2026-12-15), 25.5 s of it four
 * vendor files (wasm-vips, Monaco) that do not change between builds. So each
 * result is kept in a cache keyed by a hash of the file's bytes, the settings
 * and the zlib and brotli versions, and an unchanged file reuses it: the same
 * bytes a fresh compress writes. A cached result is decompressed and compared
 * before it is used; anything that does not match is compressed again. Misses
 * compress on libuv's thread pool, a few files at a time. Entries unused for
 * 14 days are removed.
 *
 * Usage: node scripts/precompress.mjs [distDir]   (default: $CASCADE_DIST_DIR or dist)
 * Cache: node_modules/.cache/cascade-precompress, or $CASCADE_PRECOMPRESS_CACHE
 * (`off` compresses everything, as before).
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const root = path.resolve(import.meta.dirname, '..');
const dist = path.resolve(process.argv[2] ?? process.env.CASCADE_DIST_DIR ?? path.join(root, 'dist'));
const COMPRESSIBLE = /\.(?:wasm|js|mjs|css|svg|json)$/;
const cacheSetting = process.env.CASCADE_PRECOMPRESS_CACHE;
const cacheDir = cacheSetting === 'off' ? null : path.resolve(cacheSetting || path.join(root, 'node_modules', '.cache', 'cascade-precompress'));
const KEEP_MS = 14 * 24 * 3600 * 1000;
/** Everything that decides the output bytes besides the input. */
const RECIPE = `precompress 1; brotli q11 lgwin24 sizehint; gzip 9; zlib ${process.versions.zlib}; brotli ${process.versions.brotli}`;
const brotliCompress = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

function* files(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* files(full);
    else if (COMPRESSIBLE.test(entry.name)) yield full;
  }
}

const compress = async (bytes) => {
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
  return { br, gz };
};

/** The cached pair for these bytes, only if both decompress back to them. */
function cached(entry, bytes) {
  try {
    const br = fs.readFileSync(`${entry}.br`);
    const gz = fs.readFileSync(`${entry}.gz`);
    if (!zlib.brotliDecompressSync(br).equals(bytes) || !zlib.gunzipSync(gz).equals(bytes)) return null;
    const now = new Date();
    fs.utimesSync(`${entry}.br`, now, now);
    fs.utimesSync(`${entry}.gz`, now, now);
    return { br, gz };
  } catch {
    return null;
  }
}

function store(entry, { br, gz }) {
  try {
    fs.mkdirSync(path.dirname(entry), { recursive: true });
    for (const [suffix, data] of [['.br', br], ['.gz', gz]]) {
      const temporary = `${entry}${suffix}.${process.pid}.tmp`;
      fs.writeFileSync(temporary, data);
      fs.renameSync(temporary, `${entry}${suffix}`);
    }
  } catch {
    // The cache is an optimisation; the dist files are already written.
  }
}

function prune() {
  if (!cacheDir || !fs.existsSync(cacheDir)) return;
  const cutoff = Date.now() - KEEP_MS;
  for (const shard of fs.readdirSync(cacheDir)) {
    const folder = path.join(cacheDir, shard);
    if (!fs.statSync(folder).isDirectory()) continue;
    for (const name of fs.readdirSync(folder)) {
      const file = path.join(folder, name);
      if (fs.statSync(file).mtimeMs < cutoff) fs.rmSync(file, { force: true });
    }
  }
}

let raw = 0;
let brotli = 0;
let count = 0;
let hits = 0;
async function one(file) {
  const bytes = fs.readFileSync(file);
  if (bytes.length < 1024) return;
  const key = createHash('sha256').update(RECIPE).update('\0').update(bytes).digest('hex');
  const entry = cacheDir && path.join(cacheDir, key.slice(0, 2), key);
  let pair = entry && cached(entry, bytes);
  if (pair) hits += 1;
  else {
    pair = await compress(bytes);
    if (entry) store(entry, pair);
  }
  const { br, gz } = pair;
  if (br.length < bytes.length) fs.writeFileSync(`${file}.br`, br);
  if (gz.length < bytes.length) fs.writeFileSync(`${file}.gz`, gz);
  raw += bytes.length;
  brotli += Math.min(br.length, bytes.length);
  count += 1;
}

// Largest first, so the vips wasm does not start last.
const queue = [...files(dist)].map((file) => [file, fs.statSync(file).size]).sort((a, b) => b[1] - a[1]).map(([file]) => file);
const workers = Array.from({ length: 4 }, async () => {
  while (queue.length) await one(queue.shift());
});
await Promise.all(workers);
prune();
console.log(`[precompress] ${count} files in ${path.relative(root, dist) || '.'}: ${(raw / 1048576).toFixed(1)} MB -> ${(brotli / 1048576).toFixed(1)} MB brotli; ${cacheDir ? `${hits} cached, ${count - hits} compressed` : 'cache off'}`);
