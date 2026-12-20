import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import type { Server } from 'node:http';
import { ProjectRoot } from '../server/src/project.js';
import { startServer } from '../server/src/index.js';

const roots: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))));
  for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true }); });

async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
  const address = probe.address();
  if (!address || typeof address === 'string') throw new Error('no probe address');
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return address.port;
}

function touch(root: string, file: string): void {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), '{}');
}

describe('listGraphFiles', () => {
  it('lists subfolder graphs after top-level ones, skipping dot-folders and node_modules', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-list-'));
    roots.push(root);
    touch(root, 'b.cascade');
    touch(root, 'derivatives/ibm/graphs/x.cascade');
    touch(root, 'node_modules/p/y.cascade');
    touch(root, '.git/z.cascade');
    touch(root, 'notes.txt');
    const project = new ProjectRoot(root);
    expect(await project.listGraphFiles()).toEqual(['b.cascade', 'derivatives/ibm/graphs/x.cascade']);
  });

  it('keeps the default graph decision to top-level files', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-list-'));
    roots.push(root);
    touch(root, 'only.cascade');
    touch(root, 'sub/other.cascade');
    expect(await new ProjectRoot(root).resolveDefaultGraph()).toBe('only.cascade');
  });

  it('serves a subfolder graph over the API by its encoded path', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-list-'));
    roots.push(root);
    fs.mkdirSync(path.join(root, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(root, 'sub/g.cascade'), '{"nodes":[]}');
    const server = startServer(new ProjectRoot(root), { port: await freePort() });
    servers.push(server);
    await new Promise<void>((r) => server.once('listening', r));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no address');
    const base = `http://127.0.0.1:${address.port}`;
    const listing = await (await fetch(`${base}/api/graph`)).json();
    expect(listing.graphs).toEqual(['sub/g.cascade']);
    const res = await fetch(`${base}/api/graph/${encodeURIComponent('sub/g.cascade')}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ nodes: [] });
  });
});
