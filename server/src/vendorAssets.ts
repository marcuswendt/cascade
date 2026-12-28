import fs from 'fs';
import path from 'path';
import type { IncomingMessage, ServerResponse } from 'http';

/**
 * `/vendor/<name>/...`: browser code that is not in @field/cascade itself but
 * Studio loads when it is installed. Monaco (@field/cascade-code-editor) and
 * wasm-vips are most of what the package used to weigh, and both are optional:
 * without the editor the code panel is a plain textarea, without wasm-vips the
 * image nodes cook on the JS kernels.
 *
 * Each is looked for at serve time, in order: the project (and its ancestors,
 * as Node resolves), inside the Cascade install, beside it (a global install:
 * `npm install -g @field/cascade @field/cascade-code-editor`), and in a
 * repository checkout's packages/<name>/. A plain Node handler, so the Vite
 * dev server mounts the same thing (vite.config.ts).
 */
export interface VendorPackage {
  /** The npm name. */
  readonly pkg: string;
  /** The folder inside the package that is served. */
  readonly dir: string;
  /** A file that must exist in it, so a half-installed package counts as absent. */
  readonly entry: string;
  /** packages/<repo> in a checkout of the Cascade repository. */
  readonly repo?: string;
}

const VENDOR_PACKAGES: Readonly<Record<string, VendorPackage>> = Object.freeze({
  'code-editor': { pkg: '@field/cascade-code-editor', dir: 'dist', entry: 'index.js', repo: 'code-editor' },
  'wasm-vips': { pkg: 'wasm-vips', dir: 'lib', entry: 'vips-es6.js' },
});

/** What a browser loads from wasm-vips's lib/: the module (also its pthread worker) and the wasm. */
export const WASM_VIPS_BROWSER_FILES: readonly string[] = Object.freeze(['vips-es6.js', 'vips.wasm']);

export interface VendorRoots {
  /** The project Studio has open. */
  readonly projectRoot?: string;
  /** The Cascade install (the folder holding dist/ and package.json). */
  readonly installRoot: string;
}

/** Every folder a package could sit in, most specific first. */
function vendorCandidates(spec: VendorPackage, roots: VendorRoots): string[] {
  const out: string[] = [];
  const parts = spec.pkg.split('/');
  if (roots.projectRoot) {
    for (let dir = path.resolve(roots.projectRoot); ; dir = path.dirname(dir)) {
      out.push(path.join(dir, 'node_modules', ...parts));
      if (path.dirname(dir) === dir) break;
    }
  }
  const install = path.resolve(roots.installRoot);
  out.push(path.join(install, 'node_modules', ...parts));
  // Beside the install: the nearest node_modules above it (global or project install).
  for (let dir = install; path.dirname(dir) !== dir; dir = path.dirname(dir)) {
    if (path.basename(dir) === 'node_modules') { out.push(path.join(dir, ...parts)); break; }
  }
  if (spec.repo) out.push(path.join(install, 'packages', spec.repo));
  return [...new Set(out)];
}

/** The served folder for `name`, or null when it is not installed anywhere Studio looks. */
export function resolveVendorDir(name: string, roots: VendorRoots): string | null {
  const spec = Object.prototype.hasOwnProperty.call(VENDOR_PACKAGES, name) ? VENDOR_PACKAGES[name] : undefined;
  if (!spec) return null;
  for (const candidate of vendorCandidates(spec, roots)) {
    const served = path.join(candidate, spec.dir);
    if (fs.existsSync(path.join(served, spec.entry))) return fs.realpathSync(served);
  }
  return null;
}

const TYPES: Readonly<Record<string, string>> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json; charset=utf-8',
  '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml',
};

/** The file a `/vendor/...` path names, or null (unknown package, not installed, or outside its folder). */
export function vendorFile(urlPath: string, roots: VendorRoots): string | null {
  let decoded: string;
  try { decoded = decodeURIComponent(urlPath.split('?')[0]); } catch { return null; }
  const match = /^\/vendor\/([^/]+)\/(.+)$/.exec(decoded);
  if (!match) return null;
  const dir = resolveVendorDir(match[1], roots);
  if (!dir) return null;
  const file = path.resolve(dir, match[2]);
  if (!file.startsWith(dir + path.sep)) return null;
  try { return fs.statSync(file).isFile() ? file : null; } catch { return null; }
}

export type VendorServe = (req: IncomingMessage, res: ServerResponse, file: string, type: string | undefined) => void;

/** Plain streaming (the Studio server swaps in its compressing sender). */
export const sendPlain: VendorServe = (req, res, file, type) => {
  if (type) res.setHeader('Content-Type', type);
  res.setHeader('Content-Length', String(fs.statSync(file).size));
  if (req.method === 'HEAD') { res.end(); return; }
  fs.createReadStream(file).pipe(res);
};

/**
 * The middleware. URLs are stable (index.js, vips.wasm) rather than hashed, so
 * responses stay fresh for ten seconds only: long enough for the ~36 workers
 * libvips starts in one page load to share a single vips-es6.js (with `no-cache`
 * each asked the server again, ~50 ms of a cold open), short enough that an
 * upgrade of the package is picked up on reload. A path that is not a vendor file falls
 * through, so a missing package is an ordinary 404 the loaders expect.
 */
export function vendorAssets(roots: () => VendorRoots, serve: VendorServe = sendPlain) {
  return (req: IncomingMessage, res: ServerResponse, next: (error?: unknown) => void): void => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !req.url?.startsWith('/vendor/')) return next();
    const file = vendorFile(req.url, roots());
    if (!file) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end('not installed');
      return;
    }
    res.setHeader('Cache-Control', 'max-age=10, must-revalidate');
    try { serve(req, res, file, TYPES[path.extname(file)]); } catch (error) { next(error); }
  };
}
