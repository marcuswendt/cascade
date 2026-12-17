import express from 'express';
import { listDerivatives } from './derivatives.js';
import { createServer } from 'http';
import { createServer as createSecureServer } from 'https';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { createGraphRouter } from './routes/graph.js';
import { createAssetsRouter } from './routes/assets.js';
import { createNodesRouter } from './routes/nodes.js';
import { createPanelsRouter } from './routes/panels.js';
import { createExecRouter } from './routes/exec.js';
import { createShellRouter } from './routes/shell.js';
import { createAgentRouter } from './routes/agent.js';
import { createGraphWatchRouter } from './routes/graphWatch.js';
import { createProjectSettingsRouter } from './routes/projectSettings.js';
import { createNetRouter } from './routes/net.js';
import { createProjectRequestBoundary, isLoopbackHost, trustedAuthority, type ServerSecurityOptions } from './security.js';
import { createMediaRouter } from './routes/media.js';
import { createSessionRouter } from './routes/session.js';
import { ProjectRoot } from './project.js';
import { buildId } from './build.js';
import { CompressionCache, compressedStatic, isolationFromEnv, isolationHeaders, sendCompressed, type StudioIsolation } from './studioStatic.js';
import { resolveVendorDir, sendPlain, vendorAssets, WASM_VIPS_BROWSER_FILES } from './vendorAssets.js';
import { bindWithFallback, DEFAULT_FALLBACK_HOSTS, type BindingController } from './hostBinding.js';

export { createDirectShellCapability } from './shell/service.js';
export type { ShellCapability, ShellRunOptions, ShellRunResult } from './shell/types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// server/src/index.ts -> server/src -> server -> repo root -> dist. Resolved
// relative to THIS file's install location, not the caller's CWD, so
// `cascade` works correctly when symlinked onto PATH and run from any
// project directory.
const CASCADE_DIST = path.resolve(__dirname, '..', '..', 'dist');

/**
 * The JSON body limit on project routes.
 *
 * It was 512 MB, which let any caller make the server buffer and parse half a
 * gigabyte on every API route. The largest real graph on 2026-11-06 was under
 * 120 KB (every `.cascade` under ~/Documents/Cascade, cache and archives
 * included); graphs keep media on disk and reference it by path, and a frozen
 * node saves its state, not its value. 32 MB is over 250 times that.
 */
export const PROJECT_JSON_LIMIT = '32mb';

export interface StartServerOptions {
  readonly port?: number;
  readonly host?: string;
  readonly trustedHosts?: readonly string[];
  readonly trustedOrigins?: readonly string[];
  /** @deprecated Use trustedOrigins. */
  readonly trustedShellOrigins?: readonly string[];
  /** Exported editors that may hand a session to this Studio; they reach /api/session and nothing else. */
  readonly editorOrigins?: readonly string[];
  /** Hosts to bind, in order, when `host` does not resolve or is not on this
   *  machine. Default `127.0.0.1`. */
  readonly fallbackHosts?: readonly string[];
  /** How often to retry the preferred host while on a fallback. */
  readonly hostRetryMs?: number;
  /** Cross-origin isolation headers; default from CASCADE_STUDIO_ISOLATION, else `require-corp`. */
  readonly isolation?: StudioIsolation;
  /** PEM certificate and key: serve https (a secure context, so wasm-vips loads on a LAN or tailnet name). Default plain http. */
  readonly tls?: { readonly cert: string | Buffer; readonly key: string | Buffer };
}

/** The HTTP server plus where it is actually bound, which may be a fallback. */
export type StudioServer = ReturnType<typeof createServer> & { readonly binding: BindingController };

export function startServer(project: ProjectRoot, opts: StartServerOptions = {}): StudioServer {
  const app = express();
  const PORT = opts.port ?? (process.env.PORT ? parseInt(process.env.PORT, 10) : 3030);
  const HOST = opts.host ?? '127.0.0.1';
  const trustedHosts = Object.freeze([...(opts.trustedHosts ?? [])]);
  const fallbackHosts = opts.fallbackHosts ?? DEFAULT_FALLBACK_HOSTS;
  // A loopback fallback has to answer a local browser, or falling back would
  // serve a page whose every API call is refused. Loopback only admits local
  // processes, so this widens nothing.
  const loopbackReachable = isLoopbackHost(HOST) || fallbackHosts.some(isLoopbackHost);
  const defaultOrigins = [
    ...(loopbackReachable ? [`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`] : []),
    // Both schemes for a trusted host, because the server cannot know whether
    // something is terminating TLS in front of it.
    //
    // This was `http://` only, and behind a TLS proxy a browser sends
    // `Origin: https://name:port` — so the Host check passed and the **Origin
    // check refused it**, which 403s every POST and PUT while GETs without an
    // Origin header sail through. That is a Studio that loads, renders and
    // then silently cannot save. Measured before fixing: `httpsOrigin: 403`,
    // `httpOrigin: 200` on the same server.
    //
    // Not a widening: the Host allowlist already decides which authorities are
    // acceptable, and this only says the same authority may arrive over either
    // scheme.
    ...trustedHosts.flatMap((host) => {
      const value = trustedAuthority(host, PORT);
      const bare = value.replace(/:(?:80|443)$/, '');
      return [...new Set([value, bare])].flatMap((authority) => [
        `http://${authority}`,
        `https://${authority}`,
      ]);
    }),
  ];
  const security: ServerSecurityOptions = Object.freeze({
    host: HOST,
    port: PORT,
    trustedHosts,
    sensitiveCapabilities: isLoopbackHost(HOST) || trustedHosts.length > 0,
    trustedOrigins: Object.freeze([...(opts.trustedOrigins ?? opts.trustedShellOrigins ?? defaultOrigins)]),
  });

  // Cross-origin isolation on every response, so wasm-vips can load (see
  // studioStatic.ts; CASCADE_STUDIO_ISOLATION=off disables it).
  app.use(isolationHeaders(opts.isolation ?? isolationFromEnv()));

  // Process endpoints own their authentication and bounded parsers, so they
  // must run before the broad project parsers below. Each router terminates
  // its protected prefix.
  app.use('/api/shell', createShellRouter(project.shell, security));
  app.use('/api/exec', createExecRouter(project, security));
  app.use('/api/net', createNetRouter(project, security));
  // Launches a coding agent in the project directory, so it is gated exactly
  // like the two above and for a stronger reason: its whole job is rewriting
  // the project.
  app.use('/api/agent', createAgentRouter(project, security));
  app.use('/api/project', createProjectSettingsRouter(project, security));
  // Session handover with exported editors: its own guard and CORS allow-list (routes/session.ts).
  app.use('/api/session', createSessionRouter(security, { editorOrigins: opts.editorOrigins ?? [] }));

  const projectBoundary = createProjectRequestBoundary(security);
  app.use('/api', projectBoundary.guard);
  app.options('/api/{*splat}', projectBoundary.preflight);
  // Graph saves are the largest JSON this parses. Process routes above use
  // smaller independent limits; media uploads (routes/media.ts) are raw bodies
  // with their own.
  app.use(express.json({ limit: PROJECT_JSON_LIMIT }));
  app.use(express.urlencoded({ extended: true, limit: PROJECT_JSON_LIMIT }));

  // Body-parser failures must stay JSON. The default handler renders an HTML
  // error page, and every caller here does res.json() on the response — so an
  // oversized or malformed body arrived as a parse error about a '<' character
  // rather than as what actually went wrong.
  app.use((err: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err && (err.type === 'entity.too.large' || err.type === 'entity.parse.failed')) {
      res.status(err.status ?? 400).json({ ok: false, error: err.message, type: err.type });
      return;
    }
    next(err);
  });

  app.use('/api/graph', createGraphRouter(project));
  app.use('/api/assets', createAssetsRouter(project));
  app.use('/api/nodes', createNodesRouter(project));
  // Brand derivatives (derivatives.ts): Studio lists them and opens one with ?derivative=<id>.
  app.get('/api/derivatives', (_req, res) => {
    try { res.json({ derivatives: listDerivatives(project.root), current: project.derivative?.id ?? null }); }
    catch (err) { res.status(500).json({ error: err instanceof Error ? err.message : String(err) }); }
  });
  app.use('/api/panels', createPanelsRouter(project));
  app.use('/api/media', createMediaRouter(project));
  // Reports a `.cascade` document changing on disk, so an external rewrite
  // reloads the graph window instead of the whole app.
  app.use('/api/graph-events', createGraphWatchRouter(project));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', version: '2.0', projectRoot: project.root, isGitRepo: project.isGitRepo });
  });

  // What Studio compares against the build it loaded. Deliberately outside the
  // project boundary and unauthenticated: it is one hash of a file already
  // served to anyone who can load the page, and a stale tab has to be able to
  // ask even when nothing else about its session is still valid.
  app.get('/api/build', (_req, res) => {
    res.json({ id: buildId(CASCADE_DIST) });
  });

  // Optional browser packages found at serve time (vendorAssets.ts): the
  // Monaco code editor and wasm-vips. The Vite dev server mounts the same
  // handler (vite.config.ts).
  const vendorRoots = { projectRoot: project.root, installRoot: path.resolve(CASCADE_DIST, '..') };
  // Brotli/gzip at serve time, cached on disk by content (studioStatic.ts):
  // the 5 MB vips wasm is 1.6 MB brotli. Warmed in the background once bound.
  const compression = new CompressionCache();
  app.use(vendorAssets(() => vendorRoots, (req, res, file, type) => {
    if (!sendCompressed(compression, req, res, file, type)) sendPlain(req, res, file, type);
  }));

  // Serves the built Cascade UI itself — "cascade ." is meant to be one
  // self-contained command, not "run the server, then separately go start
  // the frontend dev server too." Falls through to the API routes above
  // (registered first) for anything under /api or /health.
  if (fs.existsSync(CASCADE_DIST)) {
    // Asset filenames carry a content hash, so a given URL's bytes never
    // change and it can be cached hard. index.html is the one file with a
    // stable URL, and it is what names the current hashes — cache that and a
    // reload can hand back the previous build's bundle. So: never store it.
    const cacheControl = (filePath: string) =>
      filePath.endsWith('index.html') ? 'no-store' : 'public, max-age=31536000, immutable';
    // The cached compressed copy goes first; anything without one yet is served as is.
    app.use(compressedStatic(CASCADE_DIST, compression, cacheControl));
    app.use(express.static(CASCADE_DIST, {
      setHeaders(res, filePath) {
        res.setHeader('Cache-Control', cacheControl(filePath));
      },
    }));
    app.get('/{*splat}', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path === '/health') return next();
      res.setHeader('Cache-Control', 'no-store');
      // By root: an install under a dot directory is otherwise refused as a dotfile.
      res.sendFile('index.html', { root: CASCADE_DIST });
    });
  } else {
    console.warn(`[cascade-server] no build found at ${CASCADE_DIST} — run "npm run build" in the Cascade repo first. API-only for now.`);
  }

  const scheme = opts.tls ? 'https' : 'http';
  const server = (opts.tls ? createSecureServer(opts.tls, app) : createServer(app)) as ReturnType<typeof createServer>;

  // Resolve-or-fall-back rather than a bare listen: a missing tailnet name or
  // address used to crash Studio on start (see hostBinding.ts).
  const binding = bindWithFallback(server, {
    port: PORT,
    preferredHost: HOST,
    fallbackHosts,
    ...(opts.hostRetryMs === undefined ? {} : { retryMs: opts.hostRetryMs }),
  });
  // Not under vitest: tests start many servers and need the CPU.
  if (!process.env.VITEST) {
    binding.ready.then(() => {
      const editor = resolveVendorDir('code-editor', vendorRoots);
      const vips = resolveVendorDir('wasm-vips', vendorRoots);
      // Of wasm-vips's lib/ only what Studio loads: not the heif / jxl / resvg side modules or the node build.
      const roots = [CASCADE_DIST, ...(editor ? [editor] : []), ...(vips ? WASM_VIPS_BROWSER_FILES.map((name) => path.join(vips, name)) : [])];
      setTimeout(() => { void compression.warm(roots); }, 1000).unref();
    }, () => {});
  }
  server.on('close', () => compression.stop());
  binding.ready.then((state) => {
    console.log(`🚀 Cascade running on ${scheme}://${state.host}:${PORT}${state.fallback ? ` (fallback; preferred ${HOST} unavailable)` : ''}`);
    console.log(`📁 Project: ${project.root}${project.isGitRepo ? ' (git)' : ' (not a git repo yet)'}`);
    if (trustedHosts.length > 0) console.log(`🔐 Trusted Studio URL: ${scheme}://${trustedAuthority(trustedHosts[0], PORT)} (all reachable VPN/interface peers are trusted)`);
  }, (error) => {
    // Not a host problem (a port in use, a permission error): surface it as
    // the server's own error, as a bare listen() did.
    server.emit('error', error);
  });

  return Object.assign(server, { binding });
}
