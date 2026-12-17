/** What the server would answer in a frozen export (frozenStudio.ts); loaded on the page's first `/api/` call. */
import type { FrozenStudioManifest } from '../cli/studioExport';
export const own = (map: Record<string, string>, key: string) => (Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined);
const READ_ONLY = { status: 403, body: { error: 'This is a frozen export: there is no server to save to.' } };

/** The answer from the manifest. Every other `/api/` path is a 404, not a request. */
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
  // The derivative it was exported in, so the page shows that mode (studioExport.ts drops the parent link).
  if (route === '/api/derivatives' && get) return { status: 200, body: { derivatives: manifest.derivative ? [manifest.derivative] : [], current: manifest.derivative?.id ?? null } };
  if (route === '/api/panels') return { status: 200, body: { panels: manifest.panel ? [manifest.panel.meta] : [] } };
  if (route === '/api/project/capability') return { status: 200, body: { capability: 'frozen' } };
  if (route === '/api/project') return get
    ? { status: 200, body: { ok: true, manifest: { name: manifest.project.name, commands: {}, credentials: [], settings: {} }, requiredCredentials: [], missingCredentials: [] } }
    : READ_ONLY;
  return { status: 404, body: { error: `${route} is not available in a frozen export` } };
}
