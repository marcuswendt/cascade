import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateNodeDefinition } from '../packages/contracts/src/index';
import { applyAliases, aliasTable, applyPropConventions } from '../packages/runtime/src/aliases';
import { diagnoseGraph, inspectProjectGraph, moduleDefinitions, validateProjectGraph } from '@/cli/projectRuntime';
import { resolveGraphAliases, rewriteAliasedGraph } from '@/cli/nodeAliases';
import { filterNodes, formatNode } from '@/cli/helpCommand';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const scaleSource = `
export const definition = {
  apiVersion: 1,
  runsOn: 'portable',
  replaces: [{ module: 'project.OldScale', props: { amount: 'factor' }, set: { mode: 'fast' } }],
  props: {
    factor: { type: 'float', default: 1 },
    mode: { type: 'string', default: 'exact' },
    dpi: { type: 'int', default: 0 },
    enabled: { type: 'bool', default: true },
  },
  outputs: { result: { kind: 'data', type: 'float' } }
} as const;
export function execute(context) { context.outputs.result.set(context.props.factor); }
`;

function project(manifest: Record<string, unknown> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-aliases-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'nodes', 'Scale'), { recursive: true });
  fs.writeFileSync(path.join(root, 'nodes', 'Scale', 'index.ts'), scaleSource);
  fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({ name: 'aliases', ...manifest }));
  return { root, file: path.join(root, 'index.cascade') };
}

const graph = (nodes: unknown[]) => ({ version: '0.2', nodes, connections: [] });
const oldNodes = [
  { id: 'a', module: 'project.OldScale', props: { amount: 3 } },
  { id: 'b', module: 'project.OldScale', props: { amount: 4, mode: 'exact' } },
];

describe('node aliases', () => {
  it('resolves an old id to its keeper with the prop map and set, warning once per old id', async () => {
    const { file } = project();
    const resolved = await resolveGraphAliases(file, graph(oldNodes), moduleDefinitions);
    expect(resolved.document.nodes[0]).toMatchObject({ module: 'project.Scale', props: { factor: 3, mode: 'fast' } });
    // A value the graph sets itself wins over `set`.
    expect(resolved.document.nodes[1].props).toEqual({ factor: 4, mode: 'exact' });
    expect(resolved.warnings).toHaveLength(1);
    expect(resolved.warnings[0]).toContain('node/deprecated-alias');
    expect(resolved.warnings[0]).toContain('project.Scale');
  });

  it('does not touch the input document and loads through check, inspect and the CLI warning', async () => {
    const { file } = project();
    const document = graph(oldNodes);
    const before = JSON.stringify(document);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await validateProjectGraph(file, document);
    const inspected = await inspectProjectGraph(file, document);
    const printed = warn.mock.calls.map((call) => String(call[0])).filter((text) => text.includes('node/deprecated-alias'));
    warn.mockRestore();
    expect(JSON.stringify(document)).toBe(before);
    expect(inspected.nodes.map((node: any) => node.module)).toEqual(['project.Scale', 'project.Scale']);
    expect(inspected.deterministic).toBe(true);
    expect(printed).toHaveLength(2); // one per call, never one per node
    const diagnosed = await diagnoseGraph(file, document);
    expect(diagnosed.errors).toEqual([]);
    expect(diagnosed.warnings.filter((text) => text.includes('node/deprecated-alias'))).toHaveLength(1);
  });

  it('reads project aliases from cascade.json (a keeper that lives elsewhere, e.g. core)', async () => {
    const { file } = project({
      aliases: { 'commons.still-crop': { module: 'cascade.image.Crop', props: { w: 'width' }, set: { anchor: 'center' } } },
    });
    const resolved = await resolveGraphAliases(file, graph([{ id: 'c', module: 'commons.still-crop', props: { w: 100 } }]), moduleDefinitions);
    expect(resolved.document.nodes[0]).toMatchObject({ module: 'cascade.image.Crop', props: { width: 100, anchor: 'center' } });
    expect(resolved.warnings[0]).toContain('cascade.image.Crop');
  });

  it('follows a chain of aliases and composes the maps', () => {
    const table = aliasTable([], {
      a: { module: 'b', props: { x: 'y' }, set: { engine: 'old' } },
      b: { module: 'c', props: { y: 'z' } },
    });
    const { document } = applyAliases(graph([{ id: 'n', module: 'a', props: { x: 1 } }]), table);
    expect(document.nodes[0]).toMatchObject({ module: 'c', props: { z: 1, engine: 'old' } });
  });

  it('leaves a module that still exists alone', () => {
    const table = aliasTable([], { a: { module: 'b' } });
    const doc = graph([{ id: 'n', module: 'a' }]);
    expect(applyAliases(doc, table, (id) => id === 'a').document).toBe(doc);
  });

  it('accepts ppi for dpi and go/approve for enabled only where the definition declares them', async () => {
    const { file } = project();
    const resolved = await resolveGraphAliases(file, graph([
      { id: 's', module: 'project.Scale', props: { ppi: 300, go: false } },
      { id: 'e', module: 'cascade.image.ExportBatch', props: { ppi: 150 } },
    ]), moduleDefinitions);
    expect(resolved.document.nodes[0].props).toEqual({ dpi: 300, enabled: false });
    expect(resolved.document.nodes[1].props).toEqual({ dpi: 150 });
    expect(resolved.warnings.filter((text) => text.includes('node/deprecated-prop-alias'))).toHaveLength(3);

    const both = { props: { dpi: {}, ppi: {} } };
    const doc = graph([{ id: 'x', module: 'm', props: { ppi: 72 } }]);
    expect(applyPropConventions(doc, () => both as never).document).toBe(doc);
    expect(applyPropConventions(doc, () => ({}) as never).document).toBe(doc);
    // The convention name set explicitly beats the old spelling.
    const win = applyPropConventions(graph([{ id: 'x', module: 'm', props: { ppi: 72, dpi: 300 } }]), () => ({ props: { dpi: {} } }) as never);
    expect(win.document.nodes[0].props).toEqual({ dpi: 300 });
  });

  it('check --fix rewrites the file to the keepers and leaves a clean graph alone', async () => {
    const { file } = project();
    fs.writeFileSync(file, JSON.stringify(graph(oldNodes), null, 2));
    expect(await rewriteAliasedGraph(file, moduleDefinitions)).toBe(true);
    const written = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(written.nodes[0]).toMatchObject({ module: 'project.Scale', props: { factor: 3, mode: 'fast' } });
    expect(await rewriteAliasedGraph(file, moduleDefinitions)).toBe(false);
  });

  it('validates replaces in a definition', () => {
    const base = { apiVersion: 1, runsOn: 'portable' } as const;
    expect(validateNodeDefinition({ ...base, replaces: [{ module: 'old', props: { a: 'b' }, set: { c: 1 } }] })).toEqual([]);
    for (const bad of [
      'old',
      [{ props: {} }],
      [{ module: 'old', props: { a: 1 } }],
      [{ module: 'old', extra: true }],
      [{ module: 'old', set: [] }],
    ]) {
      expect(validateNodeDefinition({ ...base, replaces: bad }).map((item) => item.code)).toContain('definition/invalid-replaces');
    }
  });

  it('help shows replaces on the keeper, finds it by the old name and hides the old id', () => {
    const keeper = { module: 'cascade.image.Crop', summary: 'Crop', tags: [] as string[], replaces: ['commons.still-crop'] };
    expect(filterNodes([keeper], { search: 'still-crop' }).nodes).toHaveLength(1);
    expect(formatNode({ module: 'x.Y', source: 'builtin', definition: { apiVersion: 1, runsOn: 'portable', replaces: [{ module: 'x.Old' }] } as never })).toContain('Replaces: x.Old');
  });
});
