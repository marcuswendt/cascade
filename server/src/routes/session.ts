/**
 * Session handover between an exported editor and this Studio (plan v3 step 6).
 *
 * An editor on another origin (a frozen export on a public site) asks
 * `GET /api/session/probe` to decide whether to show "Open Studio", then
 * `POST /api/session` with its snapshot and navigates here with
 * `?session=<id>`. Studio takes it once with `GET /api/session/<id>`. The
 * reverse ("Back to Editor") is the same three calls the other way round.
 *
 * Mounted before the project boundary with its own guard: an editor origin
 * reaches these routes and nothing else. CORS answers only origins named with
 * `--editor-origin` (exact, never a wildcard) plus Studio's own; the Host
 * check against DNS rebinding is the project boundary's. Sessions live in
 * memory, expire after five minutes, are taken once, and are capped in number.
 */
import { randomBytes } from 'node:crypto';
import express, { type Request, type Response, type NextFunction } from 'express';
import { parseEditorSession, SESSION_TTL_MS, sessionUrl, type EditorSessionSnapshot } from '../../../packages/contracts/src/index.js';
import { allowedAuthorities, type ServerSecurityOptions } from '../security.js';

export interface SessionStore {
  put(snapshot: EditorSessionSnapshot): { id: string; expiresAt: number };
  /** The snapshot once; null when unknown, taken or expired. */
  take(id: string): EditorSessionSnapshot | null;
}

export function createSessionStore(options: { ttlMs?: number; limit?: number; now?: () => number } = {}): SessionStore {
  const ttl = options.ttlMs ?? SESSION_TTL_MS, limit = options.limit ?? 16, now = options.now ?? Date.now;
  const entries = new Map<string, { snapshot: EditorSessionSnapshot; expiresAt: number }>();
  const sweep = () => { for (const [id, entry] of entries) if (entry.expiresAt <= now()) entries.delete(id); };
  return {
    put(snapshot) {
      sweep();
      // Oldest first out, so a flood of handovers can only push out other handovers.
      while (entries.size >= limit) entries.delete(entries.keys().next().value!);
      const id = randomBytes(18).toString('base64url');
      const expiresAt = now() + ttl;
      entries.set(id, { snapshot, expiresAt });
      return { id, expiresAt };
    },
    take(id) {
      sweep();
      const entry = entries.get(id);
      entries.delete(id);
      return entry ? entry.snapshot : null;
    },
  };
}

/** Exact origins, validated like trusted origins; `*` and anything with a path are refused at startup. */
export function editorOriginList(values: readonly string[]): Set<string> {
  return new Set(values.map((value) => {
    const url = sessionUrl(value);
    if (!url || url.origin !== value.replace(/\/$/, '')) throw new Error(`Invalid editor origin ${value}: give scheme, host and port only, no wildcard`);
    return url.origin;
  }));
}

export type SessionOriginRole = 'studio' | 'editor' | 'none' | 'refused';

/** Who is asking: Studio itself (or a non-browser client with no Origin), a configured editor, or nobody we answer. */
export function sessionOriginRole(origin: string | undefined, studio: ReadonlySet<string>, editors: ReadonlySet<string>): SessionOriginRole {
  if (origin === undefined) return 'none';
  if (studio.has(origin)) return 'studio';
  if (editors.has(origin)) return 'editor';
  return 'refused';
}

export function createSessionRouter(security: ServerSecurityOptions, options: { editorOrigins?: readonly string[]; store?: SessionStore } = {}) {
  const router = express.Router();
  const editors = editorOriginList(options.editorOrigins ?? []);
  const studio = new Set(security.trustedOrigins.map((origin) => new URL(origin).origin));
  const authorities = allowedAuthorities(security, studio);
  const store = options.store ?? createSessionStore();

  const guard = (req: Request, res: Response, next: NextFunction) => {
    const origin = req.get('Origin');
    const role = sessionOriginRole(origin, studio, editors);
    const host = req.get('Host')?.toLowerCase();
    if (!host || !authorities.has(host) || role === 'refused') { res.status(403).json({ ok: false, error: 'Session access denied' }); return; }
    if (origin) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin'); }
    res.locals.role = role;
    res.setHeader('Cache-Control', 'no-store');
    next();
  };
  router.use(guard);
  router.options('/{*splat}', (req, res) => {
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');
    // Chrome's private-network preflight, for a public page reaching a tailnet or LAN Studio.
    if (req.get('Access-Control-Request-Private-Network') === 'true') res.setHeader('Access-Control-Allow-Private-Network', 'true');
    res.status(204).end();
  });
  router.get('/probe', (_req, res) => { res.json({ ok: true, app: 'cascade-studio', session: 1 }); });
  router.post('/', express.json({ limit: '4mb' }), (req, res) => {
    let snapshot: EditorSessionSnapshot;
    try { snapshot = parseEditorSession(req.body); } catch (error) { res.status(400).json({ ok: false, error: (error as Error).message }); return; }
    // The return address may only be the sender's own origin, or (from Studio) a configured editor: never an open redirect.
    const back = snapshot.returnTo ? sessionUrl(snapshot.returnTo)!.origin : undefined;
    const origin = req.get('Origin');
    if (back && back !== origin && !(res.locals.role !== 'editor' && editors.has(back))) {
      res.status(400).json({ ok: false, error: `returnTo ${back} is neither the sender nor a configured editor origin` });
      return;
    }
    res.status(201).json({ ok: true, ...store.put(snapshot) });
  });
  router.get('/:id', (req, res) => {
    const snapshot = /^[\w-]{16,64}$/.test(req.params.id) ? store.take(req.params.id) : null;
    if (!snapshot) { res.status(404).json({ ok: false, error: 'No such session: it expired, was already opened, or never existed' }); return; }
    res.json({ ok: true, snapshot });
  });
  return router;
}
