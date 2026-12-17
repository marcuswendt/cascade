/**
 * The Studio server compresses its files at serve time and keeps each .br/.gz
 * in a disk cache keyed by the file's bytes (server/src/studioStatic.ts; it
 * replaced scripts/precompress.mjs, which wrote copies beside every file in
 * the package). A second run over the same files must do no compression work
 * and hand back the same bytes; a changed file is compressed again; a damaged
 * entry is redone.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { CompressionCache, acceptedEncodings, compressCacheDir } from '../server/src/studioStatic.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-compress-'));
  roots.push(root);
  const dist = path.join(root, 'dist');
  fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dist, 'assets', 'app.js'), 'export const value = 1;\n'.repeat(400));
  fs.writeFileSync(path.join(dist, 'assets', 'style.css'), 'body { margin: 0 }\n'.repeat(200));
  fs.writeFileSync(path.join(dist, 'small.json'), '{}'); // under 1 KB: skipped
  fs.writeFileSync(path.join(dist, 'photo.png'), Buffer.alloc(4096)); // not a compressible type
  return { dist, cache: path.join(root, 'cache') };
}

const FILES = ['assets/app.js', 'assets/style.css'];

/** The decoded bytes of every cached entry, per file and encoding. */
function served(cache: CompressionCache, dist: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of FILES) {
    for (const encoding of ['br', 'gz'] as const) {
      const hit = cache.lookup(path.join(dist, name), [encoding]);
      expect(hit, `${name} ${encoding}`).not.toBeNull();
      const data = fs.readFileSync(hit!.path);
      out[`${name}.${encoding}`] = data.toString('base64');
      const decoded = encoding === 'br' ? zlib.brotliDecompressSync(data) : zlib.gunzipSync(data);
      expect(decoded.equals(fs.readFileSync(path.join(dist, name)))).toBe(true);
    }
  }
  return out;
}

describe('compression cache', () => {
  it('reuses every entry on a second run (a new process), byte for byte', async () => {
    const { dist, cache } = fixture();
    const first = new CompressionCache(cache);
    await first.warm([dist]);
    expect(first.compressed).toBe(2);
    const bytes = served(first, dist);

    const second = new CompressionCache(cache);
    await second.warm([dist]);
    expect(second.compressed).toBe(0);
    expect(served(second, dist)).toEqual(bytes);
    expect(second.lookup(path.join(dist, 'small.json'), ['br'])).toBeNull();
    expect(second.lookup(path.join(dist, 'photo.png'), ['br'])).toBeNull();
  });

  it('compresses a changed file again, and redoes a damaged entry', async () => {
    const { dist, cache } = fixture();
    await new CompressionCache(cache).warm([dist]);

    fs.appendFileSync(path.join(dist, 'assets', 'app.js'), '// edited\n');
    const edited = new CompressionCache(cache);
    await edited.warm([dist]);
    expect(edited.compressed).toBe(1);
    const fresh = served(edited, dist);

    for (const shard of fs.readdirSync(cache)) {
      for (const name of fs.readdirSync(path.join(cache, shard))) fs.writeFileSync(path.join(cache, shard, name), 'damaged');
    }
    const repaired = new CompressionCache(cache);
    // A damaged entry is never served: the lookup misses and queues the file.
    expect(repaired.lookup(path.join(dist, 'assets', 'app.js'), ['br', 'gz'])).toBeNull();
    await repaired.idle();
    await repaired.warm([dist]);
    expect(repaired.compressed).toBe(2);
    expect(served(repaired, dist)).toEqual(fresh);
  });

  it('is off with CASCADE_COMPRESS_CACHE=off, and reads Accept-Encoding brotli first', async () => {
    expect(compressCacheDir({ CASCADE_COMPRESS_CACHE: 'off' })).toBeNull();
    expect(compressCacheDir({ CASCADE_COMPRESS_CACHE: '/tmp/x' })).toBe(path.resolve('/tmp/x'));
    expect(compressCacheDir({ XDG_CACHE_HOME: '/tmp/xdg' })).toBe(path.join('/tmp/xdg', 'cascade', 'compressed'));
    const { dist } = fixture();
    const off = new CompressionCache(null);
    await off.warm([dist]);
    expect(off.compressed).toBe(0);
    expect(off.lookup(path.join(dist, 'assets', 'app.js'), ['br'])).toBeNull();
    expect(acceptedEncodings('gzip, deflate, br')).toEqual(['br', 'gz']);
    expect(acceptedEncodings('gzip')).toEqual(['gz']);
    expect(acceptedEncodings('identity')).toEqual([]);
  });
});
