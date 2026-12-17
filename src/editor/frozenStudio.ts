/**
 * Frozen Studio: the same Studio bundle with no server behind it (plan v3, step 2).
 *
 * `cascade export --studio` writes the Studio build beside `frozen-studio.json`
 * and names that file in `<meta name="cascade-frozen">`. When the tag is there,
 * Studio's server calls are answered from the manifest and never reach the
 * network, the pre-bundled node modules go in through the loader's compiler
 * seam, and the app is locked to Editor mode. Without the tag nothing here runs.
 */
import { setEmbeddedCompiler, setProjectModuleCompiler } from '../engine/nodeModuleLoader';
import { keepStudioFile } from '../nodes/definition/studioImages';
import { setProjectPanelCompiler } from './projectPanelCompiler';
import type { FrozenStudioManifest } from '../cli/studioExport';

let active: FrozenStudioManifest | null = null;

/** The manifest this page runs on, or null in a served Studio. */
export const frozenStudio = (): FrozenStudioManifest | null => active;

const own =(map: Record<string, string>, key: string) => (Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined);
const READ_ONLY = { status: 403, body: { error: 'This is a frozen export: there is no server to save to.' } };

/** What the server would answer, from the manifest. Every other `/api/` path is a 404, not a request. */
export function frozenAnswer(manifest: FrozenStudioManifest, method: string, url: URL, body?: string): { status: number; body: unknown } {
  const route = url.pathname;
  const graph = `/api/graph/${encodeURIComponent(manifest.graph.file)}`;
  const get = method.toUpperCase() === 'GET';
  if (route === '/api/graph') return { status: 200, body: { root: '', isGitRepo: false, graphs: [manifest.graph.file], default: manifest.graph.file } };
  if (route === graph) return get ? { status: 200, body: manifest.graph.document } : READ_ONLY;
  if (route === `${graph}/workspace`) return get ? { status: 200, body: null } : READ_ONLY;
  if (route === '/api/nodes' && get) return { status: 200, body: manifest.nodes };
  if (route === '/api/nodes/compiled') {
    const modules = Object.fromEntries(url.searchParams.getAll('module').map((name) => {
      const code = own(manifest.compiled, name);
      return [name, code === undefined ? { error: `${name} is not in this export` } : { code }];
    }));
    return { status: 200, body: { modules } };
  }
  if (route === '/api/nodes/compile-embedded' && !get) {
    const code = own(manifest.embedded, String((JSON.parse(body ?? '{}') as { code?: unknown }).code ?? ''));
    return code === undefined ? { status: 404, body: { error: 'This embedded module is not in this export' } } : { status: 200, body: code };
  }
  // The derivative it was exported in, so the page shows that mode. Its parent graph is not in the export: no link.
  if (route === '/api/derivatives' && get) {
    const stamp = manifest.derivative;
    return { status: 200, body: { derivatives: stamp ? [{ id: stamp.id, name: stamp.name, studioMode: stamp.studioMode, parent: stamp.parent, graph: manifest.graph.file }] : [], current: stamp?.id ?? null } };
  }
  if (route === '/api/panels') return { status: 200, body: { panels: manifest.panel ? [manifest.panel.meta] : [] } };
  if (route === '/api/project/capability') return { status: 200, body: { capability: 'frozen' } };
  if (route === '/api/project') return get
    ? { status: 200, body: { ok: true, manifest: { name: manifest.project.name, commands: {}, credentials: [], settings: {} }, requiredCredentials: [], missingCredentials: [] } }
    : READ_ONLY;
  return { status: 404, body: { error: `${route} is not available in a frozen export` } };
}

type Scope = { fetch: typeof fetch; EventSource?: typeof EventSource; location?: { href: string } };

/** Answer `/api/` from the manifest, feed modules through the compiler seam, and make the server's event streams inert. */
export function installFrozenStudio(manifest: FrozenStudioManifest | Promise<FrozenStudioManifest>, scope: Scope = globalThis as unknown as Scope): Promise<FrozenStudioManifest> {
  const ready = Promise.resolve(manifest).then((loaded) => (active = loaded));
  const missing = (what: string) => Promise.reject(new Error(`${what} is not in this export`));
  setProjectModuleCompiler(async (name) => own((await ready).compiled, name) ?? missing(name));
  setEmbeddedCompiler(async (code) => own((await ready).embedded, code) ?? missing('This embedded module'));
  setProjectPanelCompiler(async (name) => {
    const { panel } = await ready;
    return panel?.meta.name === name ? panel.code : missing(`Panel ${name}`);
  });
  const base = scope.location?.href ?? 'http://frozen.invalid/';
  const local = (input: string) => {
    const url = new URL(input, base);
    return url.origin === new URL(base).origin && url.pathname.startsWith('/api/') ? url : null;
  };
  const network = scope.fetch.bind(scope);
  scope.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = local(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (!url) return network(input, init);
    const method = init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET');
    // A node's written file stays in the page, where the Viewer and the next node read it.
    const file = url.pathname === '/api/assets' && init?.body instanceof FormData ? init.body.get('file') : null;
    if (file instanceof Blob) {
      const name = 'name' in file ? String(file.name) : 'asset.bin';
      return Response.json({ path: keepStudioFile(new Uint8Array(await file.arrayBuffer()), name, file.type) });
    }
    const answer = frozenAnswer(await ready, method, url, typeof init?.body === 'string' ? init.body : undefined);
    const text = typeof answer.body === 'string';
    return new Response(text ? (answer.body as string) : JSON.stringify(answer.body), {
      status: answer.status, headers: { 'Content-Type': text ? 'text/javascript' : 'application/json' },
    });
  }) as typeof fetch;
  if (!scope.EventSource) return ready;
  const Original: typeof EventSource = scope.EventSource;
  // The graph and node-change streams have no server to come from: a source that never opens and never errors.
  scope.EventSource = class extends EventTarget {
    readyState = 2; withCredentials = false; onopen = null; onmessage = null; onerror = null;
    constructor(readonly url: string, init?: EventSourceInit) {
      super();
      if (!local(String(url))) return new Original(url, init) as never;
    }
    close(): void {}
  } as unknown as typeof EventSource;
  return ready;
}

/**
 * Installed while this module is first evaluated, which main.ts makes the first
 * thing that happens: some modules ask the server for things as they load
 * (projectDefinition.ts probes the shell route), before any startup code runs.
 * Resolves to the manifest once it has loaded; null in a served Studio.
 */
const tag = typeof document === 'undefined' ? null : document.querySelector('meta[name="cascade-frozen"]')?.getAttribute('content');
export const frozenStudioReady: Promise<FrozenStudioManifest | null> = tag
  ? installFrozenStudio(fetch(tag).then(async (response) => {
    if (!response.ok) throw new Error(`The frozen Studio manifest ${tag} did not load (HTTP ${response.status})`);
    return await response.json() as FrozenStudioManifest;
  }))
  : Promise.resolve(null);
