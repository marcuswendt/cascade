import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CascadeDocument, DefinitionNodeRegistration } from '../packages/runtime/src/index';
import { createRuntime } from '../packages/runtime/src/runtime';
import { createNodeRuntimeHost } from '../packages/runtime/src/node';
import {
  applyScene,
  createScene,
  editorGraphVersion,
  resolveScene,
  sceneFile,
  selectEditorSubgraph,
  validateEditor,
} from '../packages/runtime/src/editor/index';
import { exportStudio, normalizeBase } from '@/cli/studioExport';
import { exportEditor, prepareExport, publicVerdict, scanForLeaks } from '@/cli/editorExport';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function graph(): CascadeDocument {
  return {
    version: '0.2',
    nodes: [
      { id: 'source', module: 'project.Source' },
      { id: 'group', module: 'cascade.core.Subnet' },
      { id: 'inner', module: 'project.Shape', parent: 'group', props: { radius: 3, colour: '#111111' } },
      { id: 'out', module: 'project.Render', props: { dpi: 300 } },
      { id: 'unused', module: 'project.Shape' },
    ],
    connections: [
      [['source', 0, 'value'], ['inner', 0, 'label']],
      [['inner', 0, 'shape'], ['out', 0, 'shape']],
    ],
    editor: {
      id: 'shapes',
      parameters: [
        { id: 'radius', node: 'inner', prop: 'radius', control: 'slider', min: 0, max: 10 },
        { id: 'colour', node: 'inner', prop: 'colour', control: 'color' },
        { id: 'mode', node: 'out', prop: 'mode', control: 'select', options: ['a', { value: 'b', label: 'B' }] },
        { id: 'font', node: 'inner', prop: 'font', control: 'file', embed: 'never' },
        { id: 'image', node: 'inner', prop: 'image', control: 'file' },
      ],
      outputs: [{ id: 'png', node: 'out', port: 'image', format: 'png', view: true }],
    },
  } as unknown as CascadeDocument;
}

describe('editor subgraph and version', () => {
  it('ships what the outputs need, with subnet ancestors, and nothing else', () => {
    expect([...selectEditorSubgraph(graph())].sort()).toEqual(['group', 'inner', 'out', 'source']);
  });

  it('stops at a frozen source', () => {
    const document = graph();
    const frozen = { ...document, nodes: [{ id: 'upstream', module: 'project.Live' }, ...document.nodes],
      connections: [...(document.connections ?? []), [['upstream', 0, 'x'], ['source', 0, 'y']]],
      editor: { ...document.editor!, freeze: [{ node: 'source', output: 'value', snapshot: 'frozen/source.json' }] } } as CascadeDocument;
    expect(selectEditorSubgraph(frozen).has('upstream')).toBe(false);
    expect(selectEditorSubgraph(frozen).has('source')).toBe(true);
  });

  it('keeps the version across value edits and changes it on rewiring', () => {
    const base = editorGraphVersion(graph());
    const tuned = applyScene(graph(), createScene(graph(), { values: { radius: 9 } })).document;
    expect(editorGraphVersion(tuned)).toBe(base);
    const rewired = { ...graph(), connections: [graph().connections![1]] } as CascadeDocument;
    expect(editorGraphVersion(rewired)).not.toBe(base);
  });

  it('reports declarations that point nowhere', () => {
    const document = graph();
    const broken = { ...document, editor: { ...document.editor!, outputs: [{ id: 'x', node: 'missing', port: 'p', format: 'png' }] } } as CascadeDocument;
    expect(validateEditor(broken).map((item) => item.code)).toContain('editor/output-node');
  });

  it('accepts a playback loop and refuses one that cannot play', () => {
    const document = graph();
    const withPlayback = (playback: unknown) =>
      validateEditor({ ...document, editor: { ...document.editor!, playback } } as CascadeDocument).filter((item) => item.severity === 'error');
    expect(withPlayback({ fps: 25, frames: 100 })).toEqual([]);
    expect(withPlayback({ fps: 23.976, frames: 1 })).toEqual([]);
    for (const fps of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, '25', undefined])
      expect(withPlayback({ fps, frames: 100 }).map((item) => item.code)).toEqual(['editor/playback-fps']);
    for (const frames of [0, -5, 2.5, Number.NaN, Number.POSITIVE_INFINITY, null])
      expect(withPlayback({ fps: 25, frames }).map((item) => item.code)).toEqual(['editor/playback-frames']);
    expect(withPlayback({ fps: -1, frames: 0 })[0]!.message).toBe('editor.playback.fps must be a positive number of frames per second, got -1');
    expect(withPlayback(null).map((item) => item.code)).toEqual(['editor/playback']);
    expect(withPlayback(25).map((item) => item.code)).toEqual(['editor/playback']);
  });

  it('checks the optional keys, objects against the graph nodes', () => {
    const document = graph();
    const codes = (keys: object) =>
      validateEditor({ ...document, editor: { ...document.editor!, ...keys } } as CascadeDocument).map((item) => item.code);
    expect(codes({ help: 'Drag a slider', objects: [{ id: 'a', node: 'source' }], storage: { adapter: 'local' } })).toEqual([]);
    expect(codes({ objects: [{ id: 'a', node: 'gone' }] })).toContain('editor/object-node');
    expect(codes({ theme: { accent: 'red;}' } })).toContain('editor/theme-value');
  });
});

describe('scenes', () => {
  it('round-trips published values only', () => {
    const scene = createScene(graph(), { name: 'Derya', values: { radius: 7, mode: 'b' } });
    expect(scene.graph.id).toBe('shapes');
    expect(scene.values).toEqual({ radius: 7, colour: '#111111', mode: 'b' });
    const applied = applyScene(graph(), JSON.parse(JSON.stringify(scene)));
    expect(applied.warnings).toEqual([]);
    const inner = applied.document.nodes.find((node) => node.id === 'inner')!;
    expect(inner.props).toMatchObject({ radius: 7, colour: '#111111' });
    expect(createScene(applied.document).values).toEqual(scene.values);
  });

  it('degrades on a version mismatch: unknown ignored, wrong kinds skipped, missing keep defaults', () => {
    const resolved = resolveScene(graph(), {
      format: 'cascade.scene', version: 1, graph: { id: 'shapes', version: 'hold' },
      values: { radius: 'big', mode: 'z', gone: 1, colour: '#ff0000' },
    });
    expect(resolved.values).toEqual({ colour: '#ff0000' });
    expect(resolved.warnings.join('\n')).toMatch(/another version/);
    expect(resolved.warnings.join('\n')).toMatch(/Unknown parameter "gone"/);
    expect(resolved.warnings.join('\n')).toMatch(/expected a number/);
    expect(resolved.warnings.join('\n')).toMatch(/not one of its options/);
    const applied = applyScene(graph(), { format: 'cascade.scene', version: 1, graph: { id: 'shapes', version: '' }, values: {} });
    expect(applied.document.nodes.find((node) => node.id === 'inner')!.props).toMatchObject({ radius: 3 });
  });

  it('warns when the scene was made for another editor', () => {
    const resolved = resolveScene(graph(), { format: 'cascade.scene', version: 1, graph: { id: 'other', version: '' }, values: { radius: 2 } });
    expect(resolved.values).toEqual({ radius: 2 });
    expect(resolved.warnings[0]).toMatch(/made for "other"/);
  });

  it('never embeds a file the parameter marks embed: never, and embeds small others', async () => {
    const parameters = graph().editor!.parameters!;
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const font = await sceneFile(parameters.find((item) => item.id === 'font')!, bytes, 'Licensed.otf');
    const image = await sceneFile(parameters.find((item) => item.id === 'image')!, bytes, 'mine.png', 'image/png');
    expect(font.data).toBeUndefined();
    expect(font.sha256).toHaveLength(64);
    expect(image.data).toBe('AQIDBA==');
    const scene = createScene(graph(), { files: { font: { ...font, data: 'AQIDBA==' }, image } });
    expect(scene.files?.font.data).toBeUndefined();
    const applied = applyScene(graph(), scene, { resolveFile: (parameter) => (parameter.id === 'image' ? { path: 'assets/scenes/mine.png' } : undefined) });
    expect(applied.warnings.join('\n')).toMatch(/Licensed\.otf" is not available/);
    expect(applied.document.nodes.find((node) => node.id === 'inner')!.props).toMatchObject({ image: { path: 'assets/scenes/mine.png' } });
  });

  it('refuses things that are not scenes', () => {
    expect(() => resolveScene(graph(), { values: {} })).toThrow(/Not a Cascade scene/);
  });
});

describe('runtime reuse', () => {
  it('skips nodes whose inputs and props did not change', async () => {
    const counts: Record<string, number> = { a: 0, b: 0 };
    const registration = (id: 'a' | 'b'): DefinitionNodeRegistration => ({
      kind: 'definition-v1', moduleId: `project.${id}`,
      definition: { apiVersion: 1, runsOn: 'portable', inputs: { x: { kind: 'data', type: 'float', default: 0 } }, outputs: { y: { kind: 'data', type: 'float' } }, props: { k: { type: 'float', default: 1 } } },
      loadExecute: async () => (context: any) => { counts[id]++; context.outputs.y.set(context.inputs.x + context.props.k); },
    });
    const nodes = [registration('a'), registration('b')];
    const runtime = createRuntime({ host: createNodeRuntimeHost({ modules: { resolve: async (id) => nodes.find((item) => item.moduleId === id) ?? null } }), nodes });
    const loaded = await runtime.load({ nodes: [{ id: 'a', module: 'project.a' }, { id: 'b', module: 'project.b' }], connections: [[['a', 0, 'y'], ['b', 0, 'x']]] });
    await loaded.run({ reuse: true });
    await loaded.run({ reuse: true });
    expect(counts).toEqual({ a: 1, b: 1 });
    await loaded.setProp('b', 'k', 5);
    await loaded.run({ reuse: true });
    expect(counts).toEqual({ a: 1, b: 2 });
    expect(loaded.getOutput('b', 'y')).toBe(6);
    await loaded.run();
    expect(counts).toEqual({ a: 2, b: 3 });
    await runtime.dispose();
  });

  it('refreshes a subnet whose inside changed although its own inputs did not', async () => {
    const node: DefinitionNodeRegistration = {
      kind: 'definition-v1', moduleId: 'project.k',
      definition: { apiVersion: 1, runsOn: 'portable', outputs: { y: { kind: 'data', type: 'float' } }, props: { k: { type: 'float', default: 1 } } },
      loadExecute: async () => (context: any) => context.outputs.y.set(context.props.k),
    };
    const runtime = createRuntime({ host: createNodeRuntimeHost({ modules: { resolve: async (id) => (id === 'project.k' ? node : null) } }), nodes: [node] });
    const loaded = await runtime.load({
      nodes: [
        { id: 'group', module: 'cascade.core.Subnet' },
        { id: 'k', module: 'project.k', parent: 'group' },
        { id: 'out', module: 'cascade.core.Output', parent: 'group', props: { outputIndex: 0, outputName: 'value' } },
        { id: 'after', module: 'cascade.core.Null' },
      ],
      connections: [[['k', 0, 'y'], ['out', 0, 'input']], [['group', 0, 'output_0'], ['after', 0, 'input']]],
    });
    await loaded.run({ reuse: true });
    expect(loaded.getOutput('after', 'output')).toBe(1);
    await loaded.setProp('k', 'k', 4);
    await loaded.run({ reuse: true });
    expect(loaded.getOutput('after', 'output')).toBe(4);
    await runtime.dispose();
  });
});

function project(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-export-'));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
}

const shape = (extra = '') => `
export const definition = {
  apiVersion: 1, runsOn: 'portable'${extra},
  inputs: { label: { kind: 'data', type: 'string', default: '' } },
  outputs: { svg: { kind: 'data', type: 'string' } },
  props: { radius: { type: 'float', default: 2 } },
} as const;
export function execute(context) { context.outputs.svg.set('<svg/>'); }
`;

function exportGraph(extra: Omit<Partial<CascadeDocument>, 'editor'> & { editor?: object } = {}) {
  return JSON.stringify({
    version: '0.2',
    nodes: [{ id: 'live', module: 'project.Live' }, { id: 'shape', module: 'project.Shape' }, { id: 'other', module: 'project.Shape' }],
    connections: [[['live', 0, 'svg'], ['shape', 0, 'label']]],
    annotations: [{ id: 'a', type: 'note', content: 'private' }],
    editor: { id: 'shape', parameters: [{ id: 'radius', node: 'shape', prop: 'radius' }], outputs: [{ id: 'svg', node: 'shape', port: 'svg', format: 'svg', view: true }], ...extra.editor },
  });
}

describe('cascade export boundary', () => {
  it('refuses a live source that is still wired in, naming it', async () => {
    const root = project({ 'nodes/Live/index.ts': shape(", source: 'live'"), 'nodes/Shape/index.ts': shape(), 'g.cascade': exportGraph() });
    await expect(prepareExport(path.join(root, 'g.cascade'))).rejects.toThrow(/Live data sources[\s\S]*live \(project.Live, live source\)/);
  });

  it('lists Python nodes as not exportable rather than dropping them', async () => {
    const python = shape().replace("runsOn: 'portable'", "runsOn: 'server', capabilities: ['python']");
    const root = project({ 'nodes/Live/index.ts': python, 'nodes/Shape/index.ts': shape(), 'g.cascade': exportGraph() });
    await expect(prepareExport(path.join(root, 'g.cascade'))).rejects.toThrow(/Not exportable[\s\S]*live \(project.Live: Python\/shell node\)/);
  });

  it('replaces a frozen source with its snapshot and ships only the subgraph', async () => {
    const snapshot = { format: 'cascade.frozen', version: 1, node: 'live', output: 'svg', fields: ['title', 'notes'], value: { title: 'x' }, frozenAt: '2026-10-11T00:00:00Z' };
    const root = project({
      'nodes/Live/index.ts': shape(", source: 'live'"), 'nodes/Shape/index.ts': shape(),
      'frozen/live.json': JSON.stringify(snapshot),
      'g.cascade': exportGraph({ editor: { freeze: [{ node: 'live', output: 'svg', snapshot: 'frozen/live.json' }] } }),
    });
    const prepared = await prepareExport(path.join(root, 'g.cascade'));
    expect(prepared.document.nodes.map((node) => [node.id, node.module])).toEqual([['live', 'cascade.core.Frozen'], ['shape', 'project.Shape']]);
    expect((prepared.document as { annotations?: unknown }).annotations).toBeUndefined();
    expect(prepared.plan.excluded).toEqual(['other']);
    expect(prepared.plan.personal).toEqual(['live: notes']);
    expect(prepared.document.connections).toEqual([[['live', 0, 'value'], ['shape', 0, 'label']]]);
    expect(editorGraphVersion(prepared.document)).toBe(prepared.plan.editor.graphVersion);
  });

  it('refuses licensed and hidden assets', async () => {
    for (const asset of ['assets/fonts/licensed/Helvetica.otf', '.env']) {
      const root = project({ 'nodes/Live/index.ts': shape(), 'nodes/Shape/index.ts': shape(), [asset]: 'x', 'g.cascade': exportGraph({ editor: { assets: [asset] } }) });
      await expect(prepareExport(path.join(root, 'g.cascade'))).rejects.toThrow(/licensed|visible project-relative/);
    }
  });

  it.each(['cascade.geo.Boolean', 'cascade.geo.VolumeToMesh'])('ships the solid kernel, and a policy that lets it run, only with a node that needs it: %s', async (needsKernel) => {
    const graph = (module: string, port: string) => JSON.stringify({ version: '0.2', nodes: [{ id: 'solid', module }], connections: [],
      editor: { id: 'solid', parameters: [], outputs: [{ id: 'out', node: 'solid', port, format: 'json', view: true }] } });
    const root = project({ 'g.cascade': graph(needsKernel, 'geometry') });
    const file = path.join(root, 'g.cascade'), out = path.join(root, 'site');
    const read = (name: string) => fs.readFileSync(path.join(out, name), 'utf8');
    const { plan } = await exportEditor(file, { out, log: () => {} });
    expect(plan.files.map((item) => item.path)).toEqual(expect.arrayContaining(['manifold.js', 'manifold.wasm']));
    expect(read('editor-worker.js')).toMatch(/import\("\.\/manifold\.js"\)/);
    expect(read('editor.js')).not.toContain('manifold.js');
    expect(read('vercel.json')).toContain("script-src 'self' 'wasm-unsafe-eval';");

    fs.writeFileSync(file, graph('cascade.geo.MeshToVolume', 'geometry'));
    await exportEditor(file, { out, log: () => {} });
    expect(fs.readdirSync(out).filter((name) => /manifold/.test(name))).toEqual([]);
    expect(read('editor-worker.js')).not.toMatch(/manifold\.js|solidKernel/);
    expect(read('vercel.json')).toContain("script-src 'self';");
  });

  it('ships declared OFL fonts and loads them in the page and the worker', async () => {
    // Cloud Volumes (08b9e53): the exported editor drew "DM Mono" with the
    // system monospace, because nothing shipped the project's font.
    const font = { family: 'DM Mono', file: 'assets/fonts/DMMono-Regular.woff2', license: 'OFL-1.1' };
    const root = project({ 'nodes/Live/index.ts': shape(), 'nodes/Shape/index.ts': shape(), [font.file]: 'woff2', 'g.cascade': exportGraph({ editor: { fonts: [font] } }) });
    const prepared = await prepareExport(path.join(root, 'g.cascade'));
    expect(prepared.plan.files.map((file) => file.path)).toContain('assets/assets/fonts/DMMono-Regular.woff2');
    const out = path.join(root, '..', `${path.basename(root)}-site`);
    roots.push(out);
    await exportEditor(path.join(root, 'g.cascade'), { out, log: () => {} });
    expect(fs.readFileSync(path.join(out, 'assets', 'assets', 'fonts', 'DMMono-Regular.woff2'), 'utf8')).toBe('woff2');
    expect(fs.readFileSync(path.join(out, 'index.html'), 'utf8')).toContain('@font-face{font-family:"DM Mono";src:url("./assets/assets/fonts/DMMono-Regular.woff2")');
    // A phone lays the page out at its width and never scales it; only the preview zooms.
    expect(fs.readFileSync(path.join(out, 'index.html'), 'utf8')).toContain('content="width=device-width,initial-scale=1,viewport-fit=cover,maximum-scale=1"');
    for (const bundle of ['editor.js', 'editor-worker.js']) expect(fs.readFileSync(path.join(out, bundle), 'utf8')).toContain('FontFace');
  }, 60_000);

  it('ships editor.playback into the built editor, and nothing when it is absent', async () => {
    const root = project({ 'nodes/Live/index.ts': shape(), 'nodes/Shape/index.ts': shape(), 'g.cascade': exportGraph({ editor: { playback: { fps: 25, frames: 100 } } }) });
    const prepared = await prepareExport(path.join(root, 'g.cascade'));
    expect(prepared.document.editor!.playback).toEqual({ fps: 25, frames: 100 });
    const out = path.join(root, '..', `${path.basename(root)}-site`);
    roots.push(out);
    await exportEditor(path.join(root, 'g.cascade'), { out, log: () => {} });
    expect(fs.readFileSync(path.join(out, 'editor.js'), 'utf8')).toMatch(/playback:\{fps:25,frames:100\}/);
    const plain = project({ 'nodes/Live/index.ts': shape(), 'nodes/Shape/index.ts': shape(), 'g.cascade': exportGraph() });
    expect((await prepareExport(path.join(plain, 'g.cascade'))).document.editor).not.toHaveProperty('playback');
    const broken = project({ 'nodes/Live/index.ts': shape(), 'nodes/Shape/index.ts': shape(), 'g.cascade': exportGraph({ editor: { playback: { fps: 0, frames: 100 } } }) });
    await expect(prepareExport(path.join(broken, 'g.cascade'))).rejects.toThrow(/editor.playback.fps must be a positive number/);
  }, 60_000);

  it('ships every Editor mode key unchanged, in the plain and the --studio export', async () => {
    const keys = {
      groups: ['Light'], collapsed: ['Light/Fog'], help: 'Drag', theme: { accent: '#ff0000' }, storage: { adapter: 'local', namespace: 'x' },
      viewport: { background: '#000000', camera: { position: [0, 0, 5], fov: 40 } },
      crops: [{ name: 'Cover', camera: { yaw: 1 }, gate: '4:5' }],
      lists: [{ id: 'items', label: 'Items', node: 'shape', prop: 'items', fields: [{ key: 'name', label: 'Name', control: 'text' }] }],
      objects: [{ id: 'o', node: 'shape', parameters: ['radius'] }], shortcuts: [{ key: 'Mod+ArrowUp', param: 'radius', step: 1 }],
      buttons: [{ id: 'flat', label: 'Flat', group: 'Light', order: -1, actions: [{ do: 'reset', params: ['radius'] }] }],
      links: [{ from: 'radius', to: 'edge', mode: 'scale', by: 0.5 }],
      parameters: [
        { id: 'radius', node: 'shape', prop: 'radius', group: 'Light', options: [{ value: 1, label: 'One', group: 'Small' }, { value: 2, label: 'Two' }] },
        { id: 'edge', node: 'shape', prop: 'edge', group: 'Light', subgroup: 'Fog', inherits: { param: 'radius', blank: -1 },
          visibleWhen: { any: [{ param: 'radius', gt: 1 }, [{ param: 'radius', ne: 0 }, { param: 'radius', lte: 1 }]] } },
      ],
    };
    const root = project({ 'nodes/Live/index.ts': shape(), 'nodes/Shape/index.ts': shape().replace('props: {', `props: { items: { type: 'string', default: '[]' }, edge: { type: 'float', default: -1 },`),
      'studio/index.html': '<html><head></head></html>', 'studio/assets/app.js': '', 'g.cascade': exportGraph({ editor: keys }) });
    const file = path.join(root, 'g.cascade'), out = path.join(root, 'studio-site');
    expect((await prepareExport(file)).document.editor).toMatchObject(keys);
    await exportStudio(file, out, path.join(root, 'studio'));
    const shipped = JSON.parse(fs.readFileSync(path.join(out, 'frozen-studio.json'), 'utf8')).graph.document.editor;
    for (const [key, value] of Object.entries(keys)) expect(shipped[key], key).toEqual(value);
    const site = path.join(root, 'site');
    await exportEditor(file, { out: site, log: () => {} });
    const bundle = fs.readFileSync(path.join(site, 'editor.js'), 'utf8');
    for (const text of ['Light/Fog', 'inherits:{param:', 'visibleWhen:{any:', 'subgroup:']) expect(bundle, text).toContain(text);
  }, 60_000);

  it('copies wasm-vips into the --studio export when it is installed, and warns when it is not', async () => {
    const files = { 'nodes/Live/index.ts': shape(), 'nodes/Shape/index.ts': shape(), 'studio/index.html': '<html><head></head></html>', 'studio/assets/app.js': '', 'g.cascade': exportGraph({}) };
    const bare = project(files);
    const { plan } = await exportStudio(path.join(bare, 'g.cascade'), path.join(bare, 'out'), path.join(bare, 'studio'));
    expect(plan.warnings.join()).toContain('wasm-vips not installed');
    expect(fs.existsSync(path.join(bare, 'out', 'vendor'))).toBe(false);

    const root = project({ ...files, 'node_modules/wasm-vips/lib/vips-es6.js': 'export default function Vips() {}', 'node_modules/wasm-vips/lib/vips.wasm': 'wasm', 'node_modules/wasm-vips/lib/vips-heif.wasm': 'heif' });
    const installed = await exportStudio(path.join(root, 'g.cascade'), path.join(root, 'out'), path.join(root, 'studio'));
    expect(installed.plan.warnings.join()).not.toContain('wasm-vips');
    expect(fs.readdirSync(path.join(root, 'out', 'vendor', 'wasm-vips')).sort()).toEqual(['vips-es6.js', 'vips.wasm']);
  }, 60_000);

  it('re-exports into a parent without touching a nested export or a file it did not write', async () => {
    const root = project({ 'nodes/Live/index.ts': shape(), 'nodes/Shape/index.ts': shape(), 'studio/index.html': '<html><head></head></html>', 'studio/assets/app.js': '', 'g.cascade': exportGraph({}) });
    const file = path.join(root, 'g.cascade'), studio = path.join(root, 'studio'), site = path.join(root, 'site'), sub = path.join(site, 'sub');
    await exportStudio(file, site, studio);
    await exportEditor(file, { out: sub, log: () => {} });
    await exportStudio(file, path.join(site, 'gallery-sub'), studio);
    fs.writeFileSync(path.join(site, 'notes.txt'), 'mine');
    // Left over from this export's own previous run: replaced.
    fs.writeFileSync(path.join(site, 'assets', 'stale.js'), '');
    fs.mkdirSync(path.join(site, 'vendor'));
    await exportStudio(file, site, studio);
    await exportEditor(file, { out: site, log: () => {} });
    for (const kept of ['sub/export-manifest.json', 'sub/editor.js', 'gallery-sub/frozen-studio.json', 'notes.txt']) expect(fs.existsSync(path.join(site, kept)), kept).toBe(true);
    for (const gone of ['assets/stale.js', 'vendor', 'frozen-studio.json']) expect(fs.existsSync(path.join(site, gone)), gone).toBe(false);
    expect(fs.existsSync(path.join(site, 'editor.js'))).toBe(true);
    expect(fs.readdirSync(root).filter((name) => name.startsWith('.cascade-'))).toEqual([]);
    // An export nested inside a folder the parent owns is refused, not deleted.
    await exportEditor(file, { out: path.join(site, 'assets', 'inner'), log: () => {} });
    await expect(exportEditor(file, { out: site, log: () => {} })).rejects.toThrow(/another export/);
    expect(fs.existsSync(path.join(site, 'assets', 'inner', 'export-manifest.json'))).toBe(true);
    expect(fs.existsSync(path.join(site, 'editor.js'))).toBe(true);
  }, 60_000);

  describe('editor.panel in the --studio export', () => {
    const panelProject = (module: string, code = "export const title = 'Knobs';\nexport function mount() { return 'declared-panel'; }") => {
      const root = project({ 'nodes/Live/index.ts': shape(), 'nodes/Shape/index.ts': shape(), 'studio/index.html': '<html><head></head></html>', 'studio/assets/app.js': '',
        'panels/Knobs/index.ts': code, 'panels/Other/index.ts': "export function mount() { return 'other-panel'; }", 'editor/panel.ts': "export function mount() { return 'player-panel'; }",
        'g.cascade': exportGraph({ editor: { panel: { module } } }) });
      return { file: path.join(root, 'g.cascade'), out: path.join(root, 'studio-site'), studio: path.join(root, 'studio') };
    };

    it('ships the declared panel, compiled, and no other', async () => {
      const { file, out, studio } = panelProject('./panels/Knobs');
      const { plan } = await exportStudio(file, out, studio);
      const text = fs.readFileSync(path.join(out, 'frozen-studio.json'), 'utf8'), manifest = JSON.parse(text);
      expect(manifest.panel.meta).toMatchObject({ name: 'Knobs', title: 'Knobs' });
      expect(manifest.panel.code).toContain('declared-panel');
      expect(manifest.graph.document.editor.panel.module).toBe('panels/Knobs/index.ts');
      expect(text).not.toContain('other-panel');
      expect(plan.warnings.join()).not.toContain('editor.panel');
    });

    it('ships nothing and warns when Studio cannot show the module', async () => {
      for (const module of ['editor/panel.ts', 'panels/Gone/index.ts']) {
        const { file, out, studio } = panelProject(module);
        const { plan } = await exportStudio(file, out, studio);
        const text = fs.readFileSync(path.join(out, 'frozen-studio.json'), 'utf8');
        expect(JSON.parse(text)).not.toHaveProperty('panel');
        expect(text).not.toContain('player-panel');
        expect(plan.warnings.join()).toContain(`editor.panel ${module} is not in this export`);
      }
    });

    it('stops on a panel that names a local path', async () => {
      const { file, out, studio } = panelProject('panels/Knobs/index.ts', "export function mount() { return '/Users/marcus/secret'; }");
      await expect(exportStudio(file, out, studio)).rejects.toThrow(/frozen-studio.json: local path/);
      expect(fs.existsSync(out)).toBe(false);
    });
  });

  describe('--base in the --studio export', () => {
    const built = {
      'studio/index.html': '<html><head><script type="module" src="/assets/index-A.js"></script><link rel="stylesheet" href="/assets/index-A.css"></head></html>',
      'studio/assets/index-A.js': 'var e=function(e){return`/`+e};new Worker(`/assets/w.js`);new URL(`/assets/c.js`,``+import.meta.url);import("./x.js")',
      'studio/assets/index-A.css': '@font-face{src:url(/assets/f.ttf)}',
      'studio/assets/f.ttf': '/assets/ in a font stays',
    };
    const site = (extra: Record<string, string> = {}) => {
      const root = project({ 'nodes/Live/index.ts': shape(), 'nodes/Shape/index.ts': shape(), ...built, ...extra, 'g.cascade': exportGraph() });
      return { file: path.join(root, 'g.cascade'), out: path.join(root, 'studio-site'), studio: path.join(root, 'studio') };
    };

    it('moves every root-absolute /assets/ address under the base', async () => {
      const { file, out, studio } = site();
      await exportStudio(file, out, studio, { base: 'volumes' });
      const read = (name: string) => fs.readFileSync(path.join(out, name), 'utf8');
      expect(read('index.html')).toContain('src="/volumes/assets/index-A.js"');
      expect(read('index.html')).toContain('href="/volumes/assets/index-A.css"');
      expect(read('index.html')).toContain('content="./frozen-studio.json"');
      expect(read('assets/index-A.js')).toBe('var e=function(e){return`/volumes/`+e};new Worker(`/volumes/assets/w.js`);new URL(`/volumes/assets/c.js`,``+import.meta.url);import("./x.js")');
      expect(read('assets/index-A.css')).toBe('@font-face{src:url(/volumes/assets/f.ttf)}');
      expect(read('assets/f.ttf')).toBe('/assets/ in a font stays');
    });

    it('leaves the site alone without a base, or with the root', async () => {
      for (const options of [{}, { base: '/' }]) {
        const { file, out, studio } = site();
        await exportStudio(file, out, studio, options);
        expect(fs.readFileSync(path.join(out, 'index.html'), 'utf8')).toContain('src="/assets/index-A.js"');
        expect(fs.readFileSync(path.join(out, 'assets/index-A.js'), 'utf8')).toContain('return`/`+e');
      }
    });

    it('stops on a preload helper it does not know, and writes nothing', async () => {
      const { file, out, studio } = site({ 'studio/assets/h.js': 'const r=t=>import.meta.resolve?import.meta.resolve(t):t,e=n=>`/`+n' });
      await expect(exportStudio(file, out, studio, { base: '/volumes/' })).rejects.toThrow(/preload helper/);
      expect(fs.existsSync(out)).toBe(false);
    });

    it('does not touch a node path that starts with a slash', async () => {
      const { file, out, studio } = site({ 'studio/assets/n.js': 'path(){return`/`+e.join(`/`)}' });
      await exportStudio(file, out, studio, { base: '/volumes/' });
      expect(fs.readFileSync(path.join(out, 'assets/n.js'), 'utf8')).toBe('path(){return`/`+e.join(`/`)}');
    });

    it('takes a plain path only', () => {
      expect(normalizeBase('volumes')).toBe('/volumes/');
      expect(normalizeBase('/a/b/')).toBe('/a/b/');
      expect(normalizeBase('/')).toBe('/');
      for (const bad of ['https://x.io/v/', '/a/../b', '/a?x', '/a b', '/a//b']) expect(() => normalizeBase(bad), bad).toThrow(/plain path/);
    });
  });

  it('refuses a font that is not OFL or sits under licensed/', async () => {
    const cases = [
      { family: 'Helvetica Now', file: 'assets/fonts/HelveticaNow.otf', license: 'commercial' },
      { family: 'Helvetica Now', file: 'assets/fonts/licensed/HelveticaNow.otf', license: 'OFL-1.1' },
    ];
    for (const font of cases) {
      const root = project({ 'nodes/Live/index.ts': shape(), 'nodes/Shape/index.ts': shape(), [font.file]: 'x', 'g.cascade': exportGraph({ editor: { fonts: [font] } }) });
      await expect(prepareExport(path.join(root, 'g.cascade'))).rejects.toThrow(/only OFL-1.1|licensed/);
    }
  });

  it('treats a public deploy as a failure unless --public says it is intended', () => {
    expect(publicVerdict(401, false)).toBe('protected');
    expect(publicVerdict(200, false)).toBe('public-by-accident');
    expect(publicVerdict(200, true)).toBe('public-as-intended');
  });

  it('stops a site that would publish a local path or a secret value', async () => {
    const root = project({ 'site/a.js': 'const p="/Users/marcus/x"', '.env.local': 'TURSO_TOKEN=abcdefghijklmnop' });
    await expect(scanForLeaks(path.join(root, 'site'), root)).rejects.toThrow(/local path/);
    fs.writeFileSync(path.join(root, 'site', 'a.js'), 'const t="abcdefghijklmnop"');
    await expect(scanForLeaks(path.join(root, 'site'), root)).rejects.toThrow(/TURSO_TOKEN/);
    fs.writeFileSync(path.join(root, 'site', 'a.js'), 'const ok=1');
    await expect(scanForLeaks(path.join(root, 'site'), root)).resolves.toBeUndefined();
  });

  it('stops a site that names an endpoint the project declares private', async () => {
    const root = project({ 'site/a.js': 'fetch("https://archive.example.org/api/moments")', 'cascade.json': JSON.stringify({ privatePatterns: ['archive\\.example\\.org'] }) });
    await expect(scanForLeaks(path.join(root, 'site'), root)).rejects.toThrow(/private pattern \/archive\\\.example\\\.org\//);
    fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({ privatePatterns: 'archive' }));
    await expect(scanForLeaks(path.join(root, 'site'), root)).rejects.toThrow(/must be a list/);
    fs.writeFileSync(path.join(root, 'cascade.json'), '{}');
    await expect(scanForLeaks(path.join(root, 'site'), root)).resolves.toBeUndefined();
  });
});

describe('Studio keeps the editor section', () => {
  it('round-trips editor through Graph.fromJSON and toJSON', async () => {
    const { Graph } = await import('@/nodes/Graph');
    const editor = { id: 'kept', parameters: [{ id: 'a', node: 'n', prop: 'p' }], outputs: [] };
    const graph = Graph.fromJSON({ version: '0.2', nodes: [], editor });
    expect(graph.toJSON().editor).toEqual(editor);
  });
});

describe('Studio scenes', () => {
  it('finds a licensed font by name and hash, and stores embedded files as assets', async () => {
    const { applySceneInStudio, sceneFromStudio } = await import('@/editor/studioScenes');
    const font = new Uint8Array([9, 9, 9]);
    const files: Record<string, Uint8Array> = { 'assets/fonts/licensed/Helvetica.otf': font, 'assets/fonts/Inter.otf': new Uint8Array([1]) };
    const uploads: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url === '/api/assets') { uploads.push('x'); return new Response(JSON.stringify({ path: './assets/images/mine.png' })); }
      const path = decodeURIComponent(url.replace(/^\/api\/media\//, '').replace(/\?raw=1$/, ''));
      return files[path] ? new Response(files[path]) : new Response('missing', { status: 404 });
    }) as typeof fetch;
    try {
      const document = graph();
      const withFont = { ...document, nodes: document.nodes.map((node) => node.id === 'inner' ? { ...node, props: { ...node.props, font: { path: 'assets/fonts/Inter.otf' } } } : node) } as CascadeDocument;
      const parameters = withFont.editor!.parameters!;
      const fontFile = await sceneFile(parameters.find((item) => item.id === 'font')!, font, 'Helvetica.otf');
      const imageFile = await sceneFile(parameters.find((item) => item.id === 'image')!, new Uint8Array([7]), 'mine.png', 'image/png');
      const scene = createScene(withFont, { values: { radius: 5 }, files: { font: fontFile, image: imageFile } });
      const { document: applied, warnings } = await applySceneInStudio(withFont, scene);
      expect(warnings).toEqual([]);
      expect(uploads).toHaveLength(1);
      expect(applied.nodes.find((node) => node.id === 'inner')!.props).toMatchObject({
        radius: 5, font: { path: 'assets/fonts/licensed/Helvetica.otf' }, image: { path: 'assets/images/mine.png' },
      });
      const saved = await sceneFromStudio(applied, 'back');
      expect(saved.files?.font.sha256).toBe(fontFile.sha256);
      expect(saved.files?.font.data).toBeUndefined();
      expect(saved.values.radius).toBe(5);
    } finally {
      globalThis.fetch = original;
    }
  });
});

/** Runs the shipped worker in `site`, driven by its own messages in a clean process, and returns what `body` returns. */
function driveWorker(root: string, document: unknown, body: string) {
  fs.writeFileSync(path.join(root, 'drive.mjs'), `
    const waiting = new Map();
    globalThis.postMessage = (reply) => waiting.get(reply.id)(reply);
    await import('./site/editor-worker.js');
    let id = 0;
    const call = async (method, ...args) => {
      const reply = await new Promise((resolve) => { waiting.set(++id, resolve); globalThis.onmessage({ data: { id, method, args } }); });
      if (!reply.ok) throw new Error(reply.error);
      return reply.value;
    };
    await call('init', ${JSON.stringify(document)}, {});
    console.log(JSON.stringify(await (async () => {${body}})()));
    process.exit(0);`);
  return JSON.parse(execFileSync(process.execPath, [path.join(root, 'drive.mjs')], { encoding: 'utf8' }));
}

describe('loops in an export', () => {
  it('ships the contents of For Each and Feedback, and the built worker runs them', async () => {
    const root = project({ 'g.cascade': JSON.stringify({
      version: '0.2',
      nodes: [
        { id: 'box', module: 'cascade.geo.Box' },
        { id: 'each', module: 'cascade.geo.ForEach', props: { pieces: 'primitive' } },
        { id: 'piece', module: 'cascade.geo.Piece', parent: 'each' },
        { id: 'grow', module: 'cascade.geo.Transform', parent: 'each' },
        { id: 'out', module: 'cascade.core.Output', parent: 'each', props: { outputIndex: 0 } },
        { id: 'loop', module: 'cascade.core.Feedback', inputs: { steps: 3 } },
        { id: 'prev', module: 'cascade.core.Previous', parent: 'loop' },
        { id: 'lift', module: 'cascade.geo.Transform', parent: 'loop', inputs: { translate: [0, 0, 10] } },
        { id: 'step', module: 'cascade.core.Output', parent: 'loop', props: { outputIndex: 0 } },
        { id: 'unused', module: 'cascade.geo.Box' },
      ],
      connections: [
        [['box', 0, 'geometry'], ['each', 0, 'geometry']],
        [['piece', 0, 'geometry'], ['grow', 0, 'geometry']],
        [['piece', 1, 'index'], ['grow', 4, 'uniformScale']],
        [['grow', 0, 'geometry'], ['out', 0, 'input']],
        [['each', 0, 'geometry'], ['loop', 0, 'initial']],
        [['prev', 0, 'value'], ['lift', 0, 'geometry']],
        [['lift', 0, 'geometry'], ['step', 0, 'input']],
      ],
      editor: { id: 'loops', parameters: [{ id: 'pieces', node: 'each', prop: 'pieces' }], outputs: [{ id: 'geo', node: 'loop', port: 'result', format: 'json', view: true }] },
    }) });
    const prepared = await prepareExport(path.join(root, 'g.cascade'));
    expect(prepared.plan.excluded).toEqual(['unused']);
    expect(prepared.document.nodes.find((node) => node.id === 'lift')).toMatchObject({ parent: 'loop', inputs: { translate: [0, 0, 10] } });
    const out = path.join(root, 'site');
    await exportEditor(path.join(root, 'g.cascade'), { out, log: () => {} });

    const { perFace, again } = driveWorker(root, prepared.document, `
      const cook = async () => ({ run: await call('run', { reuse: true }), points: [...(await call('output', 'loop', 'result')).point.P.data] });
      const perFace = await cook();
      await call('setProps', [['each', 'pieces', 'connected']]);
      return { perFace, again: await cook() };`);
    expect(perFace.run).toEqual({ status: 'completed', messages: [] });
    // Face k is scaled by its index k (a corner is k/2 from the middle), then lifted 10 in each of three steps.
    const corner = (points: number[], face: number) => [points[face * 12], points[face * 12 + 1], points[face * 12 + 2] - 30].map(Math.abs);
    expect([0, 1, 2, 3, 4, 5].map((face) => corner(perFace.points, face))).toEqual([0, 1, 2, 3, 4, 5].map((k) => [k / 2, k / 2, k / 2]));
    // A changed setting on the box reruns both loops.
    expect(again.points).not.toEqual(perFace.points);
  }, 60_000);

  it('ships a Loop block with a Feedback block inside it, and the built worker runs them', async () => {
    const root = project({ 'g.cascade': JSON.stringify({
      version: '0.2',
      nodes: [
        { id: 'box', module: 'cascade.geo.Box' },
        { id: 'faces', module: 'cascade.geo.Loop' },
        { id: 'face', module: 'cascade.geo.LoopPiece' },
        { id: 'grow', module: 'cascade.geo.Transform' },
        { id: 'passes', module: 'cascade.geo.Loop' },
        { id: 'last', module: 'cascade.geo.LoopPiece' },
        { id: 'lift', module: 'cascade.geo.Transform', inputs: { translate: [0, 0, 10] } },
        { id: 'lifted', module: 'cascade.geo.LoopEnd', props: { mode: 'feedback' }, inputs: { passes: 3 } },
        { id: 'merged', module: 'cascade.geo.LoopEnd', props: { mode: 'pieces', pieces: 'primitive' } },
        { id: 'unused', module: 'cascade.geo.Transform' },
      ],
      connections: [
        [['box', 0, 'geometry'], ['faces', 0, 'geometry']],
        [['faces', 0, 'loop'], ['face', 0, 'loop']],
        [['faces', 0, 'loop'], ['merged', 1, 'loop']],
        [['face', 0, 'geometry'], ['grow', 0, 'geometry']],
        [['face', 1, 'index'], ['grow', 4, 'uniformScale']],
        [['face', 0, 'geometry'], ['unused', 0, 'geometry']],
        [['grow', 0, 'geometry'], ['passes', 0, 'geometry']],
        [['passes', 0, 'loop'], ['last', 0, 'loop']],
        [['passes', 0, 'loop'], ['lifted', 1, 'loop']],
        [['last', 0, 'geometry'], ['lift', 0, 'geometry']],
        [['lift', 0, 'geometry'], ['lifted', 0, 'geometry']],
        [['lifted', 0, 'geometry'], ['merged', 0, 'geometry']],
      ],
      editor: { id: 'blocks', parameters: [{ id: 'mode', node: 'lifted', prop: 'mode' }], outputs: [{ id: 'geo', node: 'merged', port: 'geometry', format: 'json', view: true }] },
    }) });
    const prepared = await prepareExport(path.join(root, 'g.cascade'));
    expect(prepared.plan.excluded).toEqual(['unused']);
    await exportEditor(path.join(root, 'g.cascade'), { out: path.join(root, 'site'), log: () => {} });
    const { three, one } = driveWorker(root, prepared.document, `
      const cook = async () => ({ run: await call('run', { reuse: true }), points: [...(await call('output', 'merged', 'geometry')).point.P.data] });
      const three = await cook();
      await call('setProps', [['lifted', 'mode', 'pieces']]);
      return { three, one: await cook() };`);
    expect(three.run).toEqual({ status: 'completed', messages: [] });
    // Face k is scaled by its index k, then lifted 10 per pass. As pieces, the inner block has one piece, so one lift.
    const corner = (points: number[], face: number, lift: number) => [points[face * 12], points[face * 12 + 1], points[face * 12 + 2] - lift].map(Math.abs);
    const scaled = [0, 1, 2, 3, 4, 5].map((k) => [k / 2, k / 2, k / 2]);
    expect(scaled.map((_, face) => corner(three.points, face, 30))).toEqual(scaled);
    expect(scaled.map((_, face) => corner(one.points, face, 10))).toEqual(scaled);
  }, 60_000);
});

describe('editor engine', () => {
  it('cooks, reuses, writes and reads assets behind the async interface', async () => {
    const { LocalEngine } = await import('@/player/editorEngine');
    let cooks = 0;
    const node: DefinitionNodeRegistration = {
      kind: 'definition-v1', moduleId: 'project.Text',
      definition: { apiVersion: 1, runsOn: 'portable', outputs: { svg: { kind: 'data', type: 'string' } }, props: { r: { type: 'float', default: 1 } } },
      loadExecute: async () => (context: any) => { cooks++; context.outputs.svg.set(`<svg r="${context.props.r}"/>`); },
    };
    const engine = await LocalEngine.create({ document: { nodes: [{ id: 't', module: 'project.Text' }] }, registrations: [node], assets: {} });
    expect((await engine.nodes())[0].props.r).toEqual({ type: 'float', value: 1 });
    await engine.run({ reuse: true });
    await engine.run({ reuse: true });
    expect(cooks).toBe(1);
    await engine.setProps([['t', 'r', 4]]);
    expect(await engine.run({ reuse: true })).toEqual({ status: 'completed', messages: [] });
    expect(await engine.output('t', 'svg')).toBe('<svg r="4"/>');
    expect((await engine.outputs()).get('t')?.get('svg')).toBe('<svg r="4"/>');
    const ref = await engine.writeAsset(new Uint8Array([1, 2]), { suggestedName: 'a.bin' });
    expect([...(await engine.readAsset(ref))]).toEqual([1, 2]);
    await engine.dispose();
  });
});

describe('publishing from the Inspector', () => {
  it('creates the section, toggles, picks a free id and edits fields', async () => {
    const { togglePublished, updatePublished, findPublished, publishedGroups } = await import('@/editor/publishedParameters');
    let editor = togglePublished(undefined, 'Cloud Type.cascade', 'spec', 'seed', { label: 'Seed', min: 0, max: 99 });
    expect(editor.id).toBe('cloud-type');
    expect(findPublished(editor, 'spec', 'seed')).toMatchObject({ id: 'seed', label: 'Seed', min: 0, max: 99, order: 1 });
    editor = togglePublished(editor, 'x', 'other', 'seed');
    expect(findPublished(editor, 'other', 'seed')?.id).toBe('other.seed');
    editor = updatePublished(editor, 'spec', 'seed', { group: ' Input ', max: Number.NaN, step: 1, label: '' });
    expect(findPublished(editor, 'spec', 'seed')).toEqual({ id: 'seed', node: 'spec', prop: 'seed', min: 0, step: 1, order: 1, group: 'Input' });
    expect(publishedGroups(editor)).toEqual(['Input']);
    editor = togglePublished(editor, 'x', 'spec', 'seed');
    expect(findPublished(editor, 'spec', 'seed')).toBeUndefined();
    expect(editor.id).toBe('cloud-type');
  });
});
