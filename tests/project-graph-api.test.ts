/** Studio's saves against the real server: what it reports saved is on disk, and nobody else's edit is overwritten. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createGraphRouter } from '../server/src/routes/graph.js';
import { ProjectRoot } from '../server/src/project.js';
import { ProjectGraphDocument, readProjectGraph } from '../src/editor/projectGraphApi';
import { copyNameOf, saveProjectGraphCopy, takeTheirs } from '../src/editor/saveConflict';

const graph = (value: number) => ({ version: '0.2', metadata: { name: 'Art' }, nodes: [{ id: 'a', module: 'x', position: [0, 0], props: { value } }], connections: [] });
const text = (value: number) => JSON.stringify(graph(value));
const realFetch = globalThis.fetch;
let root: string;
let server: Server;
let puts: number;
/** Runs around each PUT; return a Response, or throw, to replace the server's answer. */
let onPut: (send: () => Promise<Response>) => Promise<Response>;

const at = (name: string) => path.join(root, name);
const valueIn = (name: string) => JSON.parse(fs.readFileSync(at(name), 'utf8')).nodes[0].props.value;
const agentSaves = (value: number) => fs.writeFileSync(at('art.cascade'), text(value));
const copies = () => fs.readdirSync(root).filter((name) => name.includes('.copy-'));
async function open(name = 'art.cascade') {
  return new ProjectGraphDocument(name, (await readProjectGraph(name)).revision);
}

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-studio-save-'));
  fs.writeFileSync(at('art.cascade'), text(1));
  const app = express().use(express.json()).use('/api/graph', createGraphRouter(new ProjectRoot(root)));
  server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  puts = 0;
  onPut = (send) => send();
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    const send = () => realFetch(origin + url, init);
    if (init?.method !== 'PUT') return send();
    puts++;
    return onPut(send);
  });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(root, { recursive: true, force: true });
});

describe('saving', () => {
  it('saves twice in a row', async () => {
    const document = await open();
    expect(await document.save(() => text(2))).toMatchObject({ status: 'saved' });
    expect(await document.save(() => text(3))).toMatchObject({ status: 'saved' });
    expect(valueIn('art.cascade')).toBe(3);
  });

  it('a second save during the first waits for it, and sees the graph as it is then', async () => {
    const document = await open();
    let value = 2;
    const first = document.save(() => text(value));
    const second = document.save(() => text(value));
    onPut = async (send) => { const response = await send(); value = 5; return response; };
    expect((await Promise.all([first, second])).map((result) => result.status)).toEqual(['saved', 'saved']);
    expect(valueIn('art.cascade')).toBe(5);
    expect(document.saving).toBe(false);
  });

  it('an edit made while a save is under way is not part of it, so the flag it sets stays right', async () => {
    const document = await open();
    let value = 2, unsaved = true;
    onPut = async (send) => { value = 9; unsaved = true; return send(); };
    await document.save(() => { unsaved = false; return text(value); });
    expect([valueIn('art.cascade'), unsaved]).toEqual([2, true]);
  });

  it('takes a save whose answer was lost as saved', async () => {
    const document = await open();
    onPut = async (send) => { await send(); throw new Error('connection lost'); };
    await expect(document.save(() => text(2))).rejects.toThrow('connection lost');
    onPut = (send) => send();
    expect(await document.save(() => text(2))).toEqual({ status: 'saved' });
    expect(await document.save(() => text(3))).toMatchObject({ status: 'saved' });
  });

  it('reports a conflict once per save and writes nothing', async () => {
    const document = await open();
    agentSaves(42);
    expect(await document.save(() => text(2))).toMatchObject({ status: 'conflict', theirs: { json: graph(42) } });
    expect([puts, valueIn('art.cascade'), copies()]).toEqual([1, 42, []]);
    expect(await document.save(() => text(2))).toMatchObject({ status: 'conflict' });
    expect(valueIn('art.cascade')).toBe(42);
  });

  it('has no "theirs" when the file was deleted', async () => {
    const document = await open();
    fs.rmSync(at('art.cascade'));
    expect(await document.save(() => text(2))).toEqual({ status: 'conflict', theirs: null });
  });

  it('passes on the warning when only the version history failed', async () => {
    const document = await open();
    fs.writeFileSync(at('.git'), 'not a repository');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await document.save(() => text(2))).toMatchObject({ status: 'saved', warning: expect.stringMatching(/version history/) });
  });

  it('a late answer changes only the document that sent it', async () => {
    fs.writeFileSync(at('other.cascade'), text(7));
    const first = await open();
    const late = first.save(() => text(2));
    const second = await open('other.cascade');
    const { revision } = second;
    await late;
    expect(second.revision).toBe(revision);
    expect(await first.save(() => null)).toEqual({ status: 'skipped' });
    expect(valueIn('other.cascade')).toBe(7);
  });
});

describe('noticing a change on disk', () => {
  it("is quiet about Studio's own save, even when the event comes before its answer", async () => {
    const document = await open();
    const save = document.save(() => text(2));
    expect(await document.readChange()).toBeNull();
    await save;
    agentSaves(42);
    expect(await document.readChange()).toMatchObject({ json: graph(42) });
  });

  it('reads again when a save begins while it is reading', async () => {
    const document = await open();
    agentSaves(1.5);
    const change = document.readChange();
    await Promise.resolve();
    await document.save(() => text(1.5));
    expect(await change).toBeNull();
  });
});

describe('the two choices of the conflict dialog', () => {
  it('"Take theirs" keeps mine in a copy and hands over theirs', async () => {
    agentSaves(42);
    let loaded: any;
    const outcome = await takeTheirs('art.cascade', 'art.copy-20261230-141502.cascade', () => text(2), async (theirs) => { loaded = theirs; return true; });
    expect(outcome).toEqual({ copy: 'art.copy-20261230-141502.cascade' });
    expect([valueIn(outcome.copy), valueIn('art.cascade'), loaded.json.nodes[0].props.value]).toEqual([2, 42, 42]);
    expect(loaded.revision).toBe((await open()).revision);
  });

  it('"Take theirs" does not replace a graph edited since the click, and says where the copy is', async () => {
    agentSaves(42);
    let mine = 2;
    const outcome = await takeTheirs('art.cascade', 'c.cascade', () => text(mine), async (_, unchanged) => { mine = 3; return unchanged(); });
    expect(outcome).toMatchObject({ copy: 'c.cascade', problem: expect.stringMatching(/changed the graph/) });
  });

  it('"Take theirs" loads nothing when the copy cannot be saved', async () => {
    onPut = async () => new Response('{"error":"disk full"}', { status: 500 });
    const load = vi.fn();
    await expect(takeTheirs('art.cascade', 'c.cascade', () => text(2), load)).rejects.toThrow('disk full');
    expect(load).not.toHaveBeenCalled();
  });

  it('"Save mine as a copy" never overwrites a copy, and the next save goes to the new one', async () => {
    agentSaves(42);
    const name = copyNameOf('art.cascade', new Date(2026, 11, 30, 14, 15, 2));
    await saveProjectGraphCopy(name, text(2));
    const copy = await saveProjectGraphCopy(name, text(3));
    expect(copy.file).toBe('art.copy-20261230-141502-2.cascade');
    await new ProjectGraphDocument(copy.file, copy.revision).save(() => text(4));
    expect([valueIn(name), valueIn(copy.file), valueIn('art.cascade')]).toEqual([2, 4, 42]);
    // The server must not take either of them for the project's graph.
    expect(await new ProjectRoot(root).resolveDefaultGraph()).toBe('art.cascade');
  });

  it('keeps the copy in the folder of its original', () => {
    expect(copyNameOf('scenes/art.cascade', new Date(2026, 0, 2, 3, 4, 5))).toBe('scenes/art.copy-20260102-030405.cascade');
  });
});
