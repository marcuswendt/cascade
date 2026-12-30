/**
 * Studio and agents edit the same `.cascade` file. No edit that was reported
 * as saved may be overwritten by another writer. Everything here goes through
 * the entry points people use: GraphFile, the CLI, and Studio's HTTP PUT.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { GraphFile } from '../src/cli/graphFile.js';
import { runEditorCommand } from '../src/cli/editorCommands.js';
import { rewriteAliasedGraph } from '../src/cli/nodeAliases.js';
import { moduleDefinitions } from '../src/cli/projectRuntime.js';
import { ProjectRoot } from '../server/src/project.js';
import { startServer } from '../server/src/index.js';

const REVISION = 'X-Cascade-Revision';
const BASE = 'X-Cascade-Base-Revision';

const valueNode = `
export const definition = {
  apiVersion: 1, runsOn: 'portable',
  props: { n: { type: 'float', default: 1 } },
  outputs: { value: { kind: 'data', type: 'any' } }
} as const;
export function execute(context) { context.outputs.value.set({ n: context.props.n }); }
`;
const fixture = () => ({
  version: '0.2',
  metadata: { name: 'Fixture' },
  nodes: [
    { id: 'a', module: 'cascade.geo.Render', position: [0, 0], props: { strokeWidth: 1 } },
    { id: 'b', module: 'cascade.geo.Render', position: [300, 0], props: { strokeWidth: 1 } },
    { id: 'v', module: 'project.Value', position: [600, 0], props: { n: 7 } },
  ],
  connections: [],
});

let root: string;
let file: string;
const servers: Server[] = [];

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-save-'));
  file = path.join(root, 'art.cascade');
  fs.mkdirSync(path.join(root, 'nodes', 'Value'), { recursive: true });
  fs.writeFileSync(path.join(root, 'nodes', 'Value', 'index.ts'), valueNode);
  fs.writeFileSync(path.join(root, 'cascade.json'), '{ "name": "save-test" }\n');
  fs.writeFileSync(file, `${JSON.stringify(fixture(), null, 2)}\n`);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  fs.rmSync(root, { recursive: true, force: true });
});

const onDisk = () => JSON.parse(fs.readFileSync(file, 'utf8'));
const widthOf = (id: string) => onDisk().nodes.find((node: any) => node.id === id).props.strokeWidth;
const litter = () => fs.readdirSync(root).filter((name) => /\.(tmp|lock|saving)/.test(name));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function edited(id: string, value: number): Promise<GraphFile> {
  const graph = await GraphFile.open(file);
  await graph.apply({ op: 'set', target: `${id}.strokeWidth`, value });
  return graph;
}

/** Someone else saves the file right after this process has read it. */
function changeAfterNextRead(change: () => void): void {
  const readFile = fsp.readFile;
  let done = false;
  vi.spyOn(fsp, 'readFile').mockImplementation((async (target: any, options: any) => {
    const text = await readFile(target, options);
    if (!done && path.resolve(String(target)) === file) { done = true; change(); }
    return text;
  }) as never);
}
function theirs(): void {
  const document = onDisk();
  document.nodes[1].props.strokeWidth = 99;
  fs.writeFileSync(file, `${JSON.stringify(document, null, 2)}\n`);
}

describe('two writers in one process', () => {
  it('an edit reported saved survives a pause between the check and the rename', async () => {
    const [one, two] = [await edited('a', 5), await edited('b', 6)];
    const rename = fsp.rename, renameSync = fs.renameSync;
    let first = true;
    vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
      if (first) { first = false; await sleep(400); }
      return rename(from, to);
    });
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (first) { first = false; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400); }
      return renameSync(from, to);
    });
    const [a, b] = await Promise.allSettled([one.save(), two.save()]);
    expect([a.status, b.status]).toContain('fulfilled');
    if (a.status === 'fulfilled') expect(widthOf('a')).toBe(5);
    if (b.status === 'fulfilled') expect(widthOf('b')).toBe(6);
    expect(litter()).toEqual([]);
  });
});

const repo = path.resolve(import.meta.dirname, '..');
const CLI = ['--import', 'tsx', '--import', path.join(repo, 'tests/fixtures/pauseRename.mjs'), path.join(repo, 'src/cli/index.ts')];
function cli(args: string[], pauseAt?: string) {
  const child = spawn(process.execPath, [...CLI, ...args], { cwd: repo, env: { ...process.env, PAUSE_AT: pauseAt ?? '' } });
  let output = '';
  child.stdout.on('data', (data) => { output += data; });
  child.stderr.on('data', (data) => { output += data; });
  const done = new Promise<{ code: number | null; output: string }>((resolve) => child.once('close', (code) => resolve({ code, output })));
  return { child, done };
}
async function until(check: () => boolean, ms = 30_000): Promise<void> {
  for (const end = Date.now() + ms; !check();) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await sleep(20);
  }
}

describe('two writers in two processes', () => {
  it('the second waits for the first, then refuses instead of overwriting it or being overwritten', async () => {
    const marker = path.join(root, 'paused');
    const first = cli(['set', file, 'a.strokeWidth', '5'], marker);
    await until(() => fs.existsSync(marker));
    const second = cli(['set', file, 'b.strokeWidth', '6']);
    await Promise.race([second.done, sleep(5000)]);
    fs.writeFileSync(`${marker}.go`, '');
    const [one, two] = await Promise.all([first.done, second.done]);
    expect([one.code, two.code], `${one.output}\n${two.output}`).toContain(0);
    if (one.code === 0) expect(widthOf('a')).toBe(5);
    if (two.code === 0) expect(widthOf('b')).toBe(6);
    expect(litter()).toEqual([]);
  }, 60_000);

  it('a writer killed while saving blocks nobody and leaves nothing behind', async () => {
    const marker = path.join(root, 'paused');
    const dead = cli(['set', file, 'a.strokeWidth', '5'], marker);
    await until(() => fs.existsSync(marker));
    const waiters = [11, 12, 13].map((value) => cli(['set', file, 'b.strokeWidth', String(value)]));
    await sleep(3000);
    dead.child.kill('SIGKILL');
    const results = await Promise.all(waiters.map((waiter) => waiter.done));
    const saved = [11, 12, 13].filter((_, index) => results[index]!.code === 0);
    expect(saved, results.map((result) => result.output).join('\n')).toHaveLength(1);
    expect(widthOf('b')).toBe(saved[0]);
    expect(widthOf('a')).toBe(1);
    expect(litter()).toEqual([]);
  }, 60_000);
});

async function serve(): Promise<string> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as net.AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  const server = startServer(new ProjectRoot(root), { port });
  servers.push(server);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  return `http://127.0.0.1:${port}/api/graph`;
}
const put = (url: string, document: unknown, base?: string | null) => fetch(url, {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json', ...(base ? { [BASE]: base } : {}) },
  body: JSON.stringify(document),
});

describe("Studio's save", () => {
  it('is refused with 409 when an agent saved after Studio loaded the graph, leaving the file as it was', async () => {
    const url = `${await serve()}/art.cascade`;
    const loaded = await fetch(url);
    const mine = await loaded.json();
    mine.nodes[0].props.strokeWidth = 3;
    await (await edited('b', 42)).save();
    const before = fs.readFileSync(file);
    const response = await put(url, mine, loaded.headers.get(REVISION));
    expect(response.status).toBe(409);
    expect((await response.json()).error).toMatch(/changed on disk/);
    expect(fs.readFileSync(file).equals(before)).toBe(true);
  });

  it('makes an agent that read the graph before it refuse, not overwrite', async () => {
    const url = `${await serve()}/art.cascade`;
    const agent = await edited('b', 42);
    const loaded = await fetch(url);
    const mine = await loaded.json();
    mine.nodes[0].props.strokeWidth = 3;
    expect((await put(url, mine, loaded.headers.get(REVISION))).status).toBe(200);
    await expect(agent.save()).rejects.toThrow(/changed on disk while it was being edited; nothing was written/);
    expect(widthOf('a')).toBe(3);
  });

  it('answers with the revision the next save needs', async () => {
    const url = `${await serve()}/art.cascade`;
    const loaded = await fetch(url);
    const mine = await loaded.json();
    mine.nodes[0].props.strokeWidth = 3;
    const first = await (await put(url, mine, loaded.headers.get(REVISION))).json();
    expect(first.revision).toMatch(/^[0-9a-f]{64}$/);
    mine.nodes[0].props.strokeWidth = 4;
    expect((await put(url, mine, first.revision)).status).toBe(200);
    expect(widthOf('a')).toBe(4);
    expect((await fetch(url)).headers.get(REVISION)).not.toBe(first.revision);
  });

  it('without a base revision (a tab from before this existed) creates but never overwrites', async () => {
    const api = await serve();
    const before = fs.readFileSync(file);
    const refused = await put(`${api}/art.cascade`, fixture());
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toMatch(/Save As.*reload/i);
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    expect((await put(`${api}/new.cascade`, fixture())).status).toBe(200);
    expect(fs.existsSync(path.join(root, 'new.cascade'))).toBe(true);
  });

  it('counts as saved, with a warning, when only the git commit failed', async () => {
    const url = `${await serve()}/art.cascade`;
    const loaded = await fetch(url);
    const mine = await loaded.json();
    mine.nodes[0].props.strokeWidth = 3;
    fs.writeFileSync(path.join(root, '.git'), 'not a repository');
    const response = await put(url, mine, loaded.headers.get(REVISION));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, committed: false, warning: expect.stringMatching(/saved/i) });
    expect(widthOf('a')).toBe(3);
  });
});

describe('the other commands that write a graph', () => {
  it('publish refuses a file that changed under it', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    changeAfterNextRead(theirs);
    await expect(runEditorCommand(['publish', file, 'a.strokeWidth'])).rejects.toThrow(/changed on disk/);
    expect(widthOf('b')).toBe(99);
  });

  it('freeze keeps an edit made while it was cooking', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    changeAfterNextRead(theirs);
    await runEditorCommand(['freeze', file, 'v', '--fields', 'n']);
    expect(widthOf('b')).toBe(99);
    expect(onDisk().editor.freeze).toEqual([{ node: 'v', output: 'value', snapshot: 'frozen/v.json' }]);
  }, 30_000);

  it('check --fix refuses a file that changed under it', async () => {
    const document = fixture();
    document.nodes[2] = { id: 'v', module: 'project.Old', position: [600, 0], props: { n: 7 } };
    fs.writeFileSync(file, JSON.stringify(document, null, 2));
    fs.writeFileSync(path.join(root, 'nodes', 'Value', 'index.ts'), valueNode.replace('apiVersion: 1,', "apiVersion: 1, replaces: [{ module: 'project.Old' }],"));
    changeAfterNextRead(theirs);
    await expect(rewriteAliasedGraph(file, moduleDefinitions)).rejects.toThrow(/changed on disk/);
    expect(widthOf('b')).toBe(99);
    expect(onDisk().nodes[2].module).toBe('project.Old');
  });
});

describe('the graph Studio opens', () => {
  it('is still the only graph when a conflict copy sits beside it', async () => {
    fs.writeFileSync(path.join(root, 'art.copy-20261230-141502.cascade'), '{}');
    fs.writeFileSync(path.join(root, 'art.copy-20261230-141502-2.cascade'), '{}');
    expect(await new ProjectRoot(root).resolveDefaultGraph()).toBe('art.cascade');
  });
});
