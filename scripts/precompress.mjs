#!/usr/bin/env node
/**
 * Writes `<file>.br` and `<file>.gz` next to Studio's wasm, JS, CSS, SVG and
 * JSON files (1 KB and up) in a built dist, which the Studio server serves
 * when the browser accepts them (server/src/studioStatic.ts). The vips wasm is
 * 5.15 MB raw and 1.61 MB brotli. A sibling is kept only if it is smaller.
 *
 * Usage: node scripts/precompress.mjs [distDir]   (default: $CASCADE_DIST_DIR or dist)
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const root = path.resolve(import.meta.dirname, '..');
const dist = path.resolve(process.argv[2] ?? process.env.CASCADE_DIST_DIR ?? path.join(root, 'dist'));
const COMPRESSIBLE = /\.(?:wasm|js|mjs|css|svg|json)$/;

function* files(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* files(full);
    else if (COMPRESSIBLE.test(entry.name)) yield full;
  }
}

let raw = 0;
let brotli = 0;
let count = 0;
for (const file of files(dist)) {
  const bytes = fs.readFileSync(file);
  if (bytes.length < 1024) continue;
  const br = zlib.brotliCompressSync(bytes, {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
      [zlib.constants.BROTLI_PARAM_LGWIN]: 24,
    },
  });
  const gz = zlib.gzipSync(bytes, { level: 9 });
  if (br.length < bytes.length) fs.writeFileSync(`${file}.br`, br);
  if (gz.length < bytes.length) fs.writeFileSync(`${file}.gz`, gz);
  raw += bytes.length;
  brotli += Math.min(br.length, bytes.length);
  count += 1;
}
console.log(`[precompress] ${count} files in ${path.relative(root, dist) || '.'}: ${(raw / 1048576).toFixed(1)} MB -> ${(brotli / 1048576).toFixed(1)} MB brotli`);
