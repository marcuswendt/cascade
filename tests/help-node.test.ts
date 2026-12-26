/**
 * `cascade help node`: a node's declaration from the package itself, so an
 * agent outside the repository can read what a node takes and makes.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { filterNodes, findNode, formatNode } from '@/cli/helpCommand';
import { VERBS } from '@/cli/verbs';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const cli = (args: string[]) => {
  try {
    return { status: 0, stdout: execFileSync(process.execPath, ['--import', 'tsx', path.resolve('src/cli/index.ts'), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
  } catch (error) {
    const failed = error as { status: number; stdout: string };
    return { status: failed.status, stdout: failed.stdout };
  }
};

describe('cascade help node', () => {
  it('prints a built-in by short name with its ports', async () => {
    const found = await findNode('Circle', os.tmpdir());
    expect(found?.module).toBe('cascade.geo.Circle');
    const text = formatNode(found!);
    expect(text).toMatch(/^cascade\.geo\.Circle/);
    expect(text).toMatch(/Outputs:\n {2}geometry {2}geometry/);
    expect(text).toContain('cascade node add <graph> cascade.geo.Circle');
  });

  it('reads a project node statically', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-help-'));
    roots.push(root);
    fs.mkdirSync(path.join(root, 'nodes', 'Ink'), { recursive: true });
    fs.writeFileSync(path.join(root, 'nodes', 'Ink', 'index.ts'), `
export const definition = {
  apiVersion: 1, runsOn: 'portable', label: 'Ink', description: 'Lays ink',
  inputs: { amount: { kind: 'data', type: 'float', default: 0.5, min: 0, max: 1, description: 'how much' } },
  outputs: { image: { kind: 'data', type: 'image' } }
} as const;
export function execute() {}
`);
    const found = await findNode('Ink', root);
    expect(found).toMatchObject({ module: 'project.Ink', source: 'project' });
    expect(formatNode(found!)).toContain('amount  float, default 0.5, range 0…1  — how much');
  });

  it('answers --json in the envelope, lists everything, and suggests on a typo', () => {
    const range = JSON.parse(cli(['help', 'node', 'cascade.assert.Range', '--json']).stdout);
    expect(range).toMatchObject({ ok: true, data: { module: 'cascade.assert.Range', definition: { props: { min: { type: 'float' } } } } });
    const all = JSON.parse(cli(['help', 'node', '--json']).stdout);
    expect(all.data.nodes.map((node: { module: string }) => node.module)).toContain('cascade.core.Null');
    const typo = cli(['help', 'node', 'Circel', '--json']);
    expect(typo.status).toBe(1);
    expect(JSON.parse(typo.stdout).error.message).toMatch(/No node type "Circel"/);
    // The image library was class-based until 2026-11-07; now it prints like any built-in.
    const blur = JSON.parse(cli(['help', 'node', 'cascade.image.Blur', '--json']).stdout);
    expect(blur).toMatchObject({ ok: true, data: { module: 'cascade.image.Blur', definition: { runsOn: 'portable', props: { radius: { type: 'float' } } } } });
  }, 60_000);

  it('prints description, category and tags for a node', async () => {
    const text = formatNode((await findNode('Blur', os.tmpdir()))!);
    expect(text).toContain('Category: adjust.');
    expect(text).toContain('Tags: soften');
    expect(text).toContain('radius  float, default 5, range 0…100  — Blur size in pixels.');
  });

  it('filters the list by category and by search words, and hides project nodes by category alone', () => {
    const nodes = [
      { module: 'cascade.image.Blur', summary: 'Blur', label: 'Blur', description: 'Soften an image.', category: 'adjust', tags: ['gaussian'] },
      { module: 'cascade.image.Text', summary: 'Text', label: 'Text', description: 'Type on an image.', category: 'type', tags: ['font'] },
      { module: 'project.acme-frame', summary: 'Frame', label: 'Frame', description: 'A client frame.', category: 'project', tags: [] },
      { module: 'project.acme-sheet', summary: 'Sheet', label: 'Sheet', description: 'Soften a sheet.', category: 'project', tags: [] },
      { module: 'commons.acme-like-name', summary: 'Grid', label: 'Grid', description: 'A grid.', category: 'layout', tags: [] },
    ];
    const names = (filter: Parameters<typeof filterNodes>[1]) => filterNodes(nodes, filter).nodes.map((node) => node.module);
    expect(names({})).toEqual(['cascade.image.Blur', 'cascade.image.Text', 'commons.acme-like-name']);
    expect(filterNodes(nodes, {}).hidden).toBe(2);
    expect(names({ all: true })).toHaveLength(5);
    expect(names({ category: 'type' })).toEqual(['cascade.image.Text']);
    expect(names({ category: 'project' })).toEqual(['project.acme-frame', 'project.acme-sheet']);
    expect(names({ search: 'soften image' })).toEqual(['cascade.image.Blur']);
    expect(names({ search: 'GAUSSIAN' })).toEqual(['cascade.image.Blur']);
    expect(names({ search: 'soften', all: true })).toEqual(['cascade.image.Blur', 'project.acme-sheet']);
    expect(() => filterNodes(nodes, { category: 'nonsense' })).toThrow(/Categories: load, adjust/);
  });

  it('lists by --category and --search through the CLI, and node_help passes the same flags', () => {
    const type = JSON.parse(cli(['help', 'node', '--category', 'type', '--json']).stdout);
    expect(type.data.nodes.map((node: { module: string }) => node.module)).toEqual(['cascade.anim.TextAnimate', 'cascade.image.Text']);
    const found = JSON.parse(cli(['help', 'node', '--search', 'gaussian', '--json']).stdout);
    expect(found.data.nodes.map((node: { module: string }) => node.module)).toEqual(['cascade.geo.VolumeSmooth', 'cascade.image.Blur', 'cascade.image.Feather']);
    const tool = VERBS.flatMap((verb) => verb.mcp ?? []).find((entry) => entry.name === 'node_help')!;
    expect(tool.call.kind === 'cli' && tool.call.argv({ category: 'load', search: 'a b', all: true }, () => '/p')).toEqual(['help', 'node', '--category', 'load', '--search', 'a b', '--all', '--project', '/p']);
  }, 60_000);

  it('ships what it reads in the package', () => {
    const files = JSON.parse(fs.readFileSync('package.json', 'utf8')).files as string[];
    expect(files).toContain('doc/NODE_REFERENCE.md');
    expect(files).toContain('dist');
  });
});
