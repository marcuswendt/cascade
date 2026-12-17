import { afterEach, describe, expect, it } from 'vitest';
import type { FrozenStudioManifest } from '@/cli/studioExport';
import { frozenStudio, installFrozenStudio } from '@/editor/frozenStudio';
import { frozenAnswer } from '@/editor/frozenAnswer';
import { setProjectPanelCompiler } from '@/editor/projectPanelCompiler';
import { discoverProjectPanels, loadProjectPanel } from '@/editor/projectPanels';
import { loadProjectModule, setEmbeddedCompiler, setProjectModuleCompiler } from '@/engine/nodeModuleLoader';
import { studioImageBytes } from '@/nodes/definition/studioImages';

const manifest: FrozenStudioManifest = {
  format: 'cascade.frozen-studio', version: 1,
  graph: { file: 'demo.cascade', document: { version: 1, nodes: [{ id: 'a', module: 'project.shape', source: 'project' }] } },
  nodes: { modules: ['shape'], runsOn: { shape: 'portable' }, icons: {} },
  compiled: { shape: 'export function execute() { return { ok: 1 }; }' },
  embedded: { 'source()': 'export function execute() {}' },
  project: { name: 'demo' },
};
const at = (pathname: string) => new URL(pathname, 'http://studio.test/');

afterEach(() => {
  setProjectModuleCompiler(null);
  setEmbeddedCompiler(null);
  setProjectPanelCompiler(null);
});

describe('frozen Studio', () => {
  it('answers each server endpoint from the manifest', () => {
    expect(frozenAnswer(manifest, 'GET', at('/api/graph')).body).toMatchObject({ graphs: ['demo.cascade'], default: 'demo.cascade' });
    expect(frozenAnswer(manifest, 'GET', at('/api/graph/demo.cascade')).body).toBe(manifest.graph.document);
    expect(frozenAnswer(manifest, 'GET', at('/api/graph/demo.cascade/workspace'))).toEqual({ status: 200, body: null });
    expect(frozenAnswer(manifest, 'GET', at('/api/nodes')).body).toBe(manifest.nodes);
    expect(frozenAnswer(manifest, 'GET', at('/api/nodes/compiled?module=shape&module=gone')).body).toEqual({
      modules: { shape: { code: manifest.compiled.shape }, gone: { error: 'gone is not in this export' } },
    });
    expect(frozenAnswer(manifest, 'POST', at('/api/nodes/compile-embedded'), JSON.stringify({ code: 'source()' })).body).toBe(manifest.embedded['source()']);
    expect(frozenAnswer(manifest, 'GET', at('/api/panels')).body).toEqual({ panels: [] });
    expect(frozenAnswer(manifest, 'GET', at('/api/project')).body).toMatchObject({ ok: true, manifest: { name: 'demo' } });
  });

  it('refuses saves with 403', () => {
    for (const route of ['/api/graph/demo.cascade', '/api/graph/demo.cascade/workspace', '/api/project'])
      expect(frozenAnswer(manifest, 'PUT', at(route)).status).toBe(403);
  });

  it('answers an unknown /api path with a local 404 and leaves other requests to the network', async () => {
    const network: string[] = [];
    const scope = { fetch: (async (input: RequestInfo | URL) => { network.push(String(input)); return new Response('page'); }) as typeof fetch, location: { href: 'http://studio.test/' } };
    await installFrozenStudio(manifest, scope);
    expect((await scope.fetch('/api/shell/capability')).status).toBe(404);
    expect(await (await scope.fetch('/api/nodes')).json()).toEqual(manifest.nodes);
    expect(await (await scope.fetch('/assets/app.js')).text()).toBe('page');
    expect(network).toEqual(['/assets/app.js']);
  });

  it('keeps a written asset in the page and feeds project modules through the compiler seam', async () => {
    const scope = { fetch: (async () => { throw new Error('no network'); }) as typeof fetch, location: { href: 'http://studio.test/' } };
    await installFrozenStudio(manifest, scope);
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }), 'out.png');
    const { path } = await (await scope.fetch('/api/assets', { method: 'POST', body: form })).json() as { path: string };
    expect(Array.from(await studioImageBytes(path) ?? [])).toEqual([1, 2, 3]);
    expect(typeof (await loadProjectModule('project.shape')).execute).toBe('function');
  });

  it('lists the shipped panel and loads its code from the manifest, and no other panel', async () => {
    const panel = { meta: { name: 'Knobs', title: 'Knobs', icon: null }, code: 'export function mount() { return "mounted"; }' };
    const scope = { fetch: (async () => { throw new Error('no network'); }) as typeof fetch, location: { href: 'http://studio.test/' } };
    await installFrozenStudio({ ...manifest, panel }, scope);
    expect(await discoverProjectPanels(scope.fetch)).toEqual([panel.meta]);
    expect((await loadProjectPanel('Knobs')).mount(null as never, null as never)).toBe('mounted');
    await expect(loadProjectPanel('Other')).rejects.toThrow('Panel Other is not in this export');
  });

  it('locks the page to its manifest once installed', async () => {
    await installFrozenStudio(manifest, { fetch: (async () => new Response('')) as typeof fetch });
    expect(frozenStudio()).toBe(manifest);
  });
});
