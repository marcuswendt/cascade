import express from 'express';
import fs from 'fs';
import path from 'path';

/**
 * How Studio's own files reach the browser: cross-origin isolated, and
 * precompressed.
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

/** What gets a `.br` / `.gz` sibling at build time (scripts/precompress.mjs). */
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
 * Serves `<file>.br` or `<file>.gz` (written at build time) instead of the
 * file when the browser accepts it, under the original Content-Type, so a
 * `.wasm` stays `application/wasm` and still compiles while it streams. A file
 * with no sibling falls through to the plain static handler.
 */
export function precompressed(root: string, cacheControl: (file: string) => string): express.RequestHandler {
  const absoluteRoot = path.resolve(root);
  return (req, res, next) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !COMPRESSIBLE.test(req.path)) return next();
    const accepted = String(req.headers['accept-encoding'] ?? '');
    const encodings = [['br', '.br'], ['gzip', '.gz']].filter(([name]) => new RegExp(`(?:^|[\\s,])${name}\\s*(?:;|,|$)`, 'i').test(accepted));
    if (encodings.length === 0) return next();
    let decoded: string;
    try { decoded = decodeURIComponent(req.path); } catch { return next(); }
    const file = path.join(absoluteRoot, decoded);
    if (!file.startsWith(absoluteRoot + path.sep)) return next();
    const hit = encodings.find(([, ext]) => fs.existsSync(file + ext));
    if (!hit) return next();
    res.setHeader('Content-Encoding', hit[0]);
    res.setHeader('Vary', 'Accept-Encoding');
    const type = contentType(file);
    if (type) res.setHeader('Content-Type', type);
    res.setHeader('Cache-Control', cacheControl(file));
    // With `root`, only the part of the path below it is checked for dotfiles (an install under ~/.something is fine).
    res.sendFile(path.relative(absoluteRoot, file) + hit[1], { root: absoluteRoot }, (error) => { if (error && !res.headersSent) { res.removeHeader('Content-Encoding'); next(); } });
  };
}
