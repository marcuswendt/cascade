/**
 * `cascade help node --search` in a project without Cascade Commons: the
 * matching shared nodes, marked as not added, and an add route that works.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NODE_CATEGORIES } from '../packages/contracts/src/index';
import { commonsAdd, commonsAddText, commonsListings } from '@/cli/commonsNodes';
import { findNode, runHelpCommand } from '@/cli/helpCommand';
import index from '@/cli/commonsIndex.json';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const json = (file: string, value: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
};

function project(manifest: Record<string, unknown> = {}): { parent: string; root: string } {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-commons-')));
  roots.push(parent);
  const root = path.join(parent, 'part');
  json(path.join(root, 'cascade.json'), { name: 'part', ...manifest });
  return { parent, root };
}

function commonsBeside(parent: string, name = 'commons'): void {
  json(path.join(parent, name, 'cascade.json'), { name: 'commons' });
  const node = path.join(parent, name, 'nodes', 'print-export');
  fs.mkdirSync(node, { recursive: true });
  fs.writeFileSync(path.join(node, 'index.ts'), "export const definition = { apiVersion: 1, runsOn: 'server', label: 'Print Export', tags: ['stl'], outputs: { file: { kind: 'data', type: 'string' } } } as const;\nexport function execute() {}\n");
}

async function help(root: string, ...args: string[]): Promise<string> {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  await runHelpCommand(['help', 'node', ...args, '--project', root]);
  return log.mock.calls.flat().join('\n');
}

describe('cascade help node: Commons nodes not added', () => {
  it('lists a match as not added, with the clone command and the cascade.json key', async () => {
    const { parent, root } = project();
    const text = await help(root, '--search', 'stl');
    expect(text).toContain('NOT ADDED to this project yet');
    expect(text).toContain('project.print-export');
    expect(text).toContain(`git clone --depth 1 https://github.com/marcuswendt/cascade-commons "${path.join(parent, 'commons')}"`);
    expect(text).toContain('"nodes": {"from":["../commons"]}');
    expect(text).not.toContain('Python setup');
    expect(await help(root, '--search', 'upscale')).toContain('Python setup');
  });

  it('carries the same in --json', async () => {
    const { root } = project();
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await runHelpCommand(['help', 'node', '--search', 'stl', '--json', '--project', root]);
    const data = JSON.parse(String(write.mock.calls[0]![0]));
    expect(data.commons.nodes.map((node: { module: string }) => node.module)).toContain('project.print-export');
    expect(data.commons.add.nodes).toEqual({ from: ['../commons'] });
    expect(data.commons.instructions).toContain('git clone');
  });

  it('lists the node as usable, and nothing as missing, once the printed key is set', async () => {
    const { parent, root } = project();
    commonsBeside(parent);
    const { clone, nodes, file } = commonsAdd(root);
    expect(clone).toBeUndefined();
    json(file, { name: 'part', nodes });
    expect(commonsListings(root)).toEqual([]);
    expect(await findNode('print-export', root)).toMatchObject({ module: 'project.print-export', from: '../commons' });
    expect(await help(root, '--search', 'stl')).not.toContain('NOT ADDED');
  });

  it('keeps the sources already there and avoids a taken folder name', () => {
    const { parent, root } = project({ nodes: { from: ['../shared'] } });
    json(path.join(parent, 'shared', 'cascade.json'), { name: 'shared' });
    json(path.join(parent, 'commons', 'cascade.json'), { name: 'something-else' });
    const add = commonsAdd(root);
    expect(add.nodes.from).toEqual(['../shared', '../cascade-commons']);
    expect(commonsAddText(add, false).join('\n')).toContain(path.join(parent, 'cascade-commons'));
  });

  it('says how to add a Commons node asked for by name, and leaves out one the project has', async () => {
    const { root } = project();
    await expect(help(root, 'print-export')).rejects.toThrow(/NOT ADDED[^]*git clone/);
    await expect(help(root, 'project.print-export')).rejects.toThrow(/NOT ADDED/);
    fs.mkdirSync(path.join(root, 'nodes', 'print-export'), { recursive: true });
    expect(commonsListings(root).map((node) => node.module)).not.toContain('project.print-export');
  });

  it('only hints at Commons in the unfiltered list', async () => {
    const text = await help(project().root);
    expect(text).toContain(`Cascade Commons has ${index.nodes.length} more shared nodes`);
    expect(text).not.toContain('git clone');
  });

  it('ships a small, well-formed index with no local paths', () => {
    expect(new Set(index.nodes.map((node) => node.name)).size).toBe(index.nodes.length);
    for (const node of index.nodes) {
      expect(NODE_CATEGORIES as readonly string[]).toContain(node.category);
      expect(node.category).not.toBe('project');
      expect(node.description).toBeTruthy();
    }
    const text = JSON.stringify(index);
    expect(text.length).toBeLessThan(20_000);
    expect(text).not.toMatch(/\/Users\/|~\//);
  });
});
