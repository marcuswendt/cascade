import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import http, { type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { parseEditorSession, studioOrigin, validateEditorKeys, type CascadeDocument, type EditorDeclaration } from '../packages/contracts/src/index.js';
import { ProjectRoot } from '../server/src/project.js';
import { startServer } from '../server/src/index.js';
import { createSessionStore, editorOriginList, sessionOriginRole } from '../server/src/routes/session.js';
import { parseStudioArgs } from '../server/src/cliCommands.js';
import {
  buildSession, cameraRows, planSession, probeStudio, studioTarget, studioUrlFor, undoDocuments, withCameras, withSession,
} from '../src/editor/sessionHandover.js';

const doc = (size = 2, extra: Partial<EditorDeclaration> = {}): CascadeDocument => ({
  version: '1.0',
  nodes: [{ id: 'march', module: 'project.March', props: { yaw: 30, pitch: 10, camDist: 4, size, label: 'x' } }],
  connections: [],
  editor: { id: 'demo', parameters: [{ id: 'size', node: 'march', prop: 'size' }], outputs: [{ id: 'image', node: 'march', port: 'out', format: 'png' }], ...extra },
} as unknown as CascadeDocument);

describe('session snapshot', () => {
  it('round-trips through JSON and validates', () => {
    const snapshot = buildSession({
      document: doc(5), file: 'graphs/demo.cascade', history: [doc(1), doc(3)], preset: 'calm', storedVersion: 'v7',
      cameras: cameraRows(doc(5) as never, () => ({ slots: [{ yaw: 90 }, ...Array(8).fill(null)], locked: true })),
      returnTo: 'https://editor.example/?session=old&x=1', now: new Date('2026-12-16T10:00:00Z'),
    });
    const back = parseEditorSession(JSON.stringify(snapshot));
    expect(back).toEqual(JSON.parse(JSON.stringify(snapshot)));
    expect(back.scene.values).toEqual({ size: 5 });
    expect(back.undo).toEqual([{ size: 1 }, { size: 3 }]);
    expect(back.cameras).toEqual([{ node: 'march', values: { yaw: 30, pitch: 10, camDist: 4 }, bookmarks: { slots: [{ yaw: 90 }, ...Array(8).fill(null)], locked: true } }]);
    expect(back.returnTo).toBe('https://editor.example/?x=1');
    expect(back.graph).toMatchObject({ file: 'graphs/demo.cascade', id: 'demo' });
  });

  it('refuses snapshots of another format or version, unsafe graph paths and return addresses', () => {
    const good = JSON.parse(JSON.stringify(buildSession({ document: doc(), file: 'demo.cascade' })));
    expect(() => parseEditorSession({ ...good, version: 2 })).toThrow(/version 2/);
    expect(() => parseEditorSession({ ...good, format: 'cascade.scene' })).toThrow(/format/);
    for (const file of ['../secret.cascade', '/etc/x.cascade', 'a/../../b.cascade', 'demo.json'])
      expect(() => parseEditorSession({ ...good, graph: { ...good.graph, file } })).toThrow(/graph/);
    expect(() => parseEditorSession({ ...good, returnTo: 'javascript:alert(1)' })).toThrow(/returnTo/);
    expect(() => parseEditorSession({ ...good, cameras: [{ node: 'n', values: { yaw: { evil: 1 } } }] })).toThrow(/camera/);
    expect(() => parseEditorSession({ ...good, undo: Array(51).fill({}) })).toThrow(/undo/);
  });

  it('applies on the same graph, warns and drops undo on another version, refuses another editor', () => {
    const snapshot = buildSession({ document: doc(5), file: 'demo.cascade', history: [doc(1)] });
    expect(planSession(doc(2), snapshot)).toEqual({ warnings: [], keepUndo: true });
    const rewired = doc(2, { parameters: [{ id: 'size', node: 'march', prop: 'size' }, { id: 'label', node: 'march', prop: 'label' }] });
    expect(planSession(rewired, snapshot)).toMatchObject({ keepUndo: false, warnings: [expect.stringMatching(/graph changed/)] });
    expect(planSession(doc(2, { id: 'other' }), snapshot).refused).toMatch(/"demo".*"other"/);
    expect(undoDocuments(doc(2), [{ size: 9 }]).map((d) => (d.nodes[0] as unknown as { props: { size: number } }).props.size)).toEqual([9]);
  });

  it('writes only camera props the node has, of the same kind', () => {
    const next = withCameras(doc(), [{ node: 'march', values: { yaw: 120, size: 99, label: 'hijack', pitch: 'up' } }, { node: 'ghost', values: { yaw: 1 } }]);
    expect((next.nodes[0] as { props: Record<string, unknown> }).props).toEqual({ yaw: 120, pitch: 10, camDist: 4, size: 2, label: 'x' });
  });
});

describe('Studio link and probe', () => {
  it('takes the export override, else the declaration, and only bare origins', () => {
    expect(studioUrlFor({ studioUrl: 'https://kuro.ts.net:8444' }, { editor: { studio: { url: 'https://a.test' } } })).toBe('https://kuro.ts.net:8444');
    expect(studioUrlFor(null, { editor: { studio: { url: 'https://a.test/' } } })).toBe('https://a.test');
    expect(studioUrlFor(null, { editor: { studio: { url: 'https://a.test/path' } } })).toBeNull();
    expect(studioOrigin('https://u:p@a.test')).toBeNull();
    expect(validateEditorKeys({ id: 'x', studio: { url: 'ftp://a' } } as never).map((i) => i.code)).toEqual(['editor/studio']);
    expect(studioTarget('https://a.test:8444', 'g/demo.cascade', 'abc')).toBe('https://a.test:8444/?graph=g%2Fdemo.cascade&session=abc');
    expect(withSession('https://e.test/?session=old', 'new')).toBe('https://e.test/?session=new');
  });

  it('reads origins as URL does, without the URL global', () => {
    for (const value of ['https://A.Test:443', 'http://a.test:80/', 'http://127.0.0.1:5173', 'https://kuro.ts.net:08444', 'http://[::1]:3000/?#'])
      expect(studioOrigin(value)).toBe(new URL(value).origin);
    for (const value of ['https://a.test/x', 'https://a.test?q=1', 'https://a.test/#top', 'https://*.test', 'https://a.test:99999', 'ws://a.test', 'https://u@a.test', 'a.test', ' https://a.test'])
      expect(studioOrigin(value)).toBeNull();
  });

  it('shows the button only when the Studio answers in time', async () => {
    const answer = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
    expect(await probeStudio('https://s.test', { fetch: answer(200, { app: 'cascade-studio', session: 1 }) })).toBe(true);
    expect(await probeStudio('https://s.test', { fetch: answer(403, { ok: false }) })).toBe(false);
    expect(await probeStudio('https://s.test', { fetch: answer(200, { app: 'something-else' }) })).toBe(false);
    expect(await probeStudio('https://s.test', { fetch: (async () => { throw new TypeError('CORS'); }) as typeof fetch })).toBe(false);
    const hang = ((_url: unknown, init?: RequestInit) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))))) as typeof fetch;
    const started = Date.now();
    expect(await probeStudio('https://s.test', { fetch: hang, timeoutMs: 30 })).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('session store', () => {
  it('expires, is taken once, and is capped', () => {
    let now = 0;
    const store = createSessionStore({ ttlMs: 1000, limit: 2, now: () => now });
    const snapshot = buildSession({ document: doc(), file: 'demo.cascade' });
    const a = store.put(snapshot);
    expect(a.id).toMatch(/^[\w-]{24}$/);
    expect(store.take(a.id)).toBe(snapshot);
    expect(store.take(a.id)).toBeNull();
    const b = store.put(snapshot);
    now = 1000;
    expect(store.take(b.id)).toBeNull();
    const [c, d, e] = [store.put(snapshot), store.put(snapshot), store.put(snapshot)];
    expect(store.take(c.id)).toBeNull();
    expect(store.take(d.id)).toBe(snapshot);
    expect(store.take(e.id)).toBe(snapshot);
  });
});

describe('session CORS', () => {
  const roots: string[] = [];
  const servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  });
  async function studio(): Promise<string> {
    const probe = http.createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const port = (probe.address() as { port: number }).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-session-'));
    roots.push(root);
    fs.writeFileSync(path.join(root, 'index.cascade'), '{}');
    const server = startServer(new ProjectRoot(root), { port, editorOrigins: ['https://editor.example'] });
    servers.push(server);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    return `http://127.0.0.1:${port}`;
  }

  it('refuses wildcards and paths in the editor allow-list', () => {
    expect(() => editorOriginList(['*'])).toThrow(/wildcard/);
    expect(() => editorOriginList(['https://editor.example/app'])).toThrow();
    expect(() => parseStudioArgs(['--editor-origin', '*'])).toThrow();
    expect(parseStudioArgs(['--editor-origin', 'https://editor.example']).editorOrigins).toEqual(['https://editor.example']);
    expect(() => editorOriginList(['null'])).toThrow();
    expect(sessionOriginRole('https://evil.example', new Set(['http://127.0.0.1:1']), new Set(['https://editor.example']))).toBe('refused');
  });

  it('answers a configured editor origin and no other, and only on /api/session', async () => {
    const base = await studio();
    const editor = { Origin: 'https://editor.example' };
    const probe = await fetch(`${base}/api/session/probe`, { headers: editor });
    expect(probe.status).toBe(200);
    expect(probe.headers.get('access-control-allow-origin')).toBe('https://editor.example');
    const stranger = await fetch(`${base}/api/session/probe`, { headers: { Origin: 'https://evil.example' } });
    expect(stranger.status).toBe(403);
    expect(stranger.headers.get('access-control-allow-origin')).toBeNull();
    const preflight = await fetch(`${base}/api/session`, { method: 'OPTIONS', headers: { ...editor, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Private-Network': 'true' } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-private-network')).toBe('true');
    expect((await fetch(`${base}/api/graph`, { headers: editor })).status).toBe(403);

    const snapshot = buildSession({ document: doc(7), file: 'index.cascade', returnTo: 'https://editor.example/x' });
    const post = await fetch(`${base}/api/session`, { method: 'POST', headers: { ...editor, 'Content-Type': 'application/json' }, body: JSON.stringify(snapshot) });
    expect(post.status).toBe(201);
    const { id } = await post.json() as { id: string };
    const taken = await fetch(`${base}/api/session/${id}`);
    expect((await taken.json() as { snapshot: unknown }).snapshot).toEqual(JSON.parse(JSON.stringify(snapshot)));
    expect((await fetch(`${base}/api/session/${id}`)).status).toBe(404);

    const redirect = buildSession({ document: doc(), file: 'index.cascade', returnTo: 'https://evil.example/' });
    const refused = await fetch(`${base}/api/session`, { method: 'POST', headers: { ...editor, 'Content-Type': 'application/json' }, body: JSON.stringify(redirect) });
    expect(refused.status).toBe(400);
    const bad = await fetch(`${base}/api/session`, { method: 'POST', headers: { ...editor, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...snapshot, version: 9 }) });
    expect(bad.status).toBe(400);
  });
});
