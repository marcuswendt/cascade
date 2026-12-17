/**
 * Studio is served cross-origin isolated and its big files compressed (at
 * serve time, cached on disk: studioStatic.ts).
 *
 * Without COOP + COEP wasm-vips refuses to load and every Studio cook runs on
 * the JS kernels (8 MP, six nodes, cold: 7.88 s against 2.67 s isolated).
 * Round 5 review, 2026-11-28. The browser proof (crossOriginIsolated, the wasm
 * fetched, the before/after settle) cannot run in CI: it is a Playwright script
 * kept with the round's scratch, see the CHANGELOG entry.
 */
import { afterEach, describe, expect, it } from 'vitest';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { Server } from 'node:http';
import { ProjectRoot } from '../server/src/project.js';
import { startServer } from '../server/src/index.js';
import { CompressionCache, compressedStatic, isolationFromEnv, isolationHeaders } from '../server/src/studioStatic.js';
import { resolveVendorDir } from '../server/src/vendorAssets.js';

const roots: string[] = [];
const servers: Server[] = [];
let nextPort = 38_000 + (process.pid % 1_000);

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const temp = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-isolation-'));
  roots.push(root);
  return root;
};

async function listen(app: express.Express): Promise<string> {
  const port = nextPort++;
  const server = await new Promise<Server>((resolve) => { const s = app.listen(port, '127.0.0.1', () => resolve(s)); });
  servers.push(server);
  return `http://127.0.0.1:${port}`;
}

const DIST = path.resolve(import.meta.dirname, '..', 'dist');

describe('isolation headers', () => {
  it('are on every Studio server response, and the API is not embeddable cross-origin', async () => {
    const root = temp();
    fs.writeFileSync(path.join(root, 'index.cascade'), '{"nodes":[]}');
    const port = nextPort++;
    const server = startServer(new ProjectRoot(root), { port, isolation: 'require-corp' });
    servers.push(server);
    await server.binding.ready;
    const health = await fetch(`http://127.0.0.1:${port}/health`);
    expect(health.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(health.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
    expect(health.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    const api = await fetch(`http://127.0.0.1:${port}/api/build`);
    expect(api.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(api.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
    expect(api.headers.get('cross-origin-resource-policy')).toBeNull();
    if (fs.existsSync(path.join(DIST, 'index.html'))) {
      for (const url of ['/', '/some/client/route']) {
        const page = await fetch(`http://127.0.0.1:${port}${url}`);
        expect(page.headers.get('cross-origin-opener-policy')).toBe('same-origin');
        expect(page.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
      }
    }
  });

  it('can be switched off, or made credentialless', async () => {
    const make = async (mode: 'off' | 'credentialless') => {
      const app = express();
      app.use(isolationHeaders(mode));
      app.get('/x', (_req, res) => { res.send('x'); });
      return fetch(`${await listen(app)}/x`);
    };
    const off = await make('off');
    expect(off.headers.get('cross-origin-opener-policy')).toBeNull();
    expect(off.headers.get('cross-origin-embedder-policy')).toBeNull();
    expect((await make('credentialless')).headers.get('cross-origin-embedder-policy')).toBe('credentialless');
    expect(isolationFromEnv({ CASCADE_STUDIO_ISOLATION: 'off' })).toBe('off');
    expect(isolationFromEnv({ CASCADE_STUDIO_ISOLATION: 'credentialless' })).toBe('credentialless');
    expect(isolationFromEnv({})).toBe('require-corp');
  });
});

describe('compressed files', () => {
  it('serve brotli, then gzip, under the original type, from the cache once warm, and plain before', async () => {
    // Under a dot directory, like an install in ~/.field-io.
    const root = path.join(temp(), '.studio');
    fs.mkdirSync(root);
    const body = Buffer.from('wasm'.repeat(5000));
    fs.writeFileSync(path.join(root, 'vips.wasm'), body);
    fs.writeFileSync(path.join(root, 'small.js'), 'a'.repeat(100));
    const cache = new CompressionCache(path.join(temp(), 'cache'));
    const app = express();
    app.use(compressedStatic(root, cache, () => 'public, max-age=1'));
    app.use(express.static(root));
    const base = await listen(app);

    // Cold: served as is, and compression is queued.
    const cold = await fetch(`${base}/vips.wasm`, { headers: { 'accept-encoding': 'br, gzip' } });
    expect(cold.headers.get('content-encoding')).toBeNull();
    expect(Buffer.from(await cold.arrayBuffer()).equals(body)).toBe(true);
    await cache.idle();
    expect(cache.compressed).toBe(1);

    // fetch decodes content-encoding, so look at the wire with the encoding header it sent.
    const br = await fetch(`${base}/vips.wasm`, { headers: { 'accept-encoding': 'br, gzip' } });
    expect(br.headers.get('content-encoding')).toBe('br');
    expect(br.headers.get('content-type')).toBe('application/wasm');
    expect(br.headers.get('vary')).toMatch(/Accept-Encoding/i);
    expect(Number(br.headers.get('content-length'))).toBe(zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length, [zlib.constants.BROTLI_PARAM_LGWIN]: 24 } }).length);
    expect(Buffer.from(await br.arrayBuffer()).equals(body)).toBe(true);

    const gz = await fetch(`${base}/vips.wasm`, { headers: { 'accept-encoding': 'gzip' } });
    expect(gz.headers.get('content-encoding')).toBe('gzip');
    expect(gz.headers.get('content-type')).toBe('application/wasm');

    const plain = await fetch(`${base}/vips.wasm`, { headers: { 'accept-encoding': 'identity' } });
    expect(plain.headers.get('content-encoding')).toBeNull();
    expect(Number(plain.headers.get('content-length'))).toBe(body.length);

    // Under 1 KB is never compressed.
    const small = await fetch(`${base}/small.js`, { headers: { 'accept-encoding': 'br, gzip' } });
    expect(small.headers.get('content-encoding')).toBeNull();
    await cache.idle();
    expect(cache.compressed).toBe(1);

    // A path that climbs out of the root is not served from a sibling.
    const escape = await fetch(`${base}/..%2f..%2fetc/passwd.js`, { headers: { 'accept-encoding': 'br' } });
    expect(escape.status).toBe(404);
  });

  // wasm-vips is an optional peer the server serves from node_modules (vendorAssets.ts), here the
  // checkout's own devDependency; the budget is the measured 1.61 MB brotli of the 5.15 MB wasm.
  const vipsDir = resolveVendorDir('wasm-vips', { installRoot: path.resolve(import.meta.dirname, '..') });
  it.skipIf(!vipsDir)('the vips wasm goes out from /vendor/wasm-vips/ at under 1.8 MB over the wire', async () => {
    const root = temp();
    fs.writeFileSync(path.join(root, 'index.cascade'), '{"nodes":[]}');
    // What the server's background warm-up does, done here up front (it is off under vitest).
    const cacheDir = path.join(temp(), 'cache');
    await new CompressionCache(cacheDir).compress(path.join(vipsDir!, 'vips.wasm'));
    const previous = process.env.CASCADE_COMPRESS_CACHE;
    process.env.CASCADE_COMPRESS_CACHE = cacheDir;
    try {
      const port = nextPort++;
      const server = startServer(new ProjectRoot(root), { port });
      servers.push(server);
      await server.binding.ready;
      const response = await fetch(`http://127.0.0.1:${port}/vendor/wasm-vips/vips.wasm`, { headers: { 'accept-encoding': 'br' } });
      expect(response.headers.get('content-type')).toBe('application/wasm');
      expect(response.headers.get('content-encoding')).toBe('br');
      expect(Number(response.headers.get('content-length'))).toBeLessThan(1_800_000);
      expect(response.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
      const bytes = Buffer.from(await response.arrayBuffer());
      expect(bytes.subarray(0, 4).toString('hex')).toBe('0061736d');
    } finally {
      if (previous === undefined) delete process.env.CASCADE_COMPRESS_CACHE;
      else process.env.CASCADE_COMPRESS_CACHE = previous;
    }
  }, 60_000);
});
