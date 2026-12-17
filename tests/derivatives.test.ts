import { afterAll, describe, expect, it } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { derivativeOfGraph, listDerivatives, projectRootOf } from '../server/src/derivatives';
import { ProjectRoot } from '../server/src/project';
import { compileProjectModule } from '../server/src/compile';
import { libPinsPlugin, libVersion, resolveLibTarget } from '../server/src/libPins';
import { staticRuntimePlugin } from '@/cli/webBuild';
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { projectModuleFile, runDeterministicProjectGraph } from '@/cli/projectRuntime';

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'derivative-project');
const GRAPH = path.join(FIXTURE, 'derivatives', 'brand', 'brand.cascade');

describe('brand derivatives: project root and own nodes/', () => {
  it('takes the nearest cascade.json above the graph as the project root', () => {
    expect(projectRootOf(GRAPH)).toBe(FIXTURE);
    expect(projectRootOf(path.join(FIXTURE, 'core.cascade'))).toBe(FIXTURE);
  });

  it('reads derivative.json with its parent link', () => {
    const [brand] = listDerivatives(FIXTURE);
    expect(brand).toMatchObject({ id: 'brand', studioMode: 'Brand Mode', parent: 'core@1', parentGraph: 'core.cascade', graph: 'derivatives/brand/brand.cascade', folder: 'derivatives/brand', libs: { stages: 1 } });
    expect(derivativeOfGraph(FIXTURE, GRAPH)?.id).toBe('brand');
    expect(derivativeOfGraph(FIXTURE, path.join(FIXTURE, 'core.cascade'))).toBeNull();
  });

  it("ProjectRoot.forGraph searches the derivative's nodes/ before the project's", async () => {
    const project = ProjectRoot.forGraph(GRAPH);
    expect(project.root).toBe(FIXTURE);
    expect(project.explicitGraph).toBe(path.join('derivatives', 'brand', 'brand.cascade'));
    expect(project.nodeLayers).toEqual([path.join('derivatives', 'brand', 'nodes'), 'nodes']);
    expect(project.nodeModuleDir('tint')).toBe(path.join('derivatives', 'brand', 'nodes', 'tint'));
    // Same name in both: the derivative's copy wins, pinned or not.
    expect(project.nodeModuleDir('gain')).toBe(path.join('derivatives', 'brand', 'nodes', 'gain'));
    expect(project.nodeModuleDir('gain@1')).toBe(path.join('derivatives', 'brand', 'nodes', 'gain'));
    // A pin the derivative cannot answer falls to the project's layer.
    expect(project.nodeModuleDir('gain@2')).toBe(path.join('nodes', 'gain'));
    expect(() => project.nodeModuleDir('gain@3')).toThrow(/node\/missing-version.*@1, @2/);
    expect(await project.listNodeModules()).toEqual(['gain', 'level', 'tint']);
  });

  it('a graph at the project root sees only the project nodes/', () => {
    const project = ProjectRoot.forGraph(path.join(FIXTURE, 'core.cascade'));
    expect(project.derivative).toBeNull();
    expect(project.nodeModuleDir('gain')).toBe(path.join('nodes', 'gain'));
    expect(() => project.nodeModuleDir('gain@1')).toThrow(/node\/missing-version/);
  });

  it('cascade <derivative folder> opens its graph in the project above', () => {
    const project = ProjectRoot.fromArg(path.join(FIXTURE, 'derivatives', 'brand'));
    expect(project.root).toBe(FIXTURE);
    expect(project.explicitGraph).toBe('derivatives/brand/brand.cascade');
    expect(project.derivative?.studioMode).toBe('Brand Mode');
  });

  it('the CLI resolves project modules through the same layers', async () => {
    const project = ProjectRoot.forGraph(GRAPH);
    const tint = await projectModuleFile(project.root, { id: 't' } as never, 'project.tint', project.nodeLayers);
    expect(tint.file).toBe(path.join(FIXTURE, 'derivatives', 'brand', 'nodes', 'tint', 'index.ts'));
  });

  it('cascade run cooks a derivative graph from the project root, its own nodes first', async () => {
    const copy = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-derivative-')));
    fs.cpSync(FIXTURE, copy, { recursive: true });
    const file = path.join(copy, 'derivatives', 'brand', 'brand.cascade');
    let gain: unknown;
    await runDeterministicProjectGraph(file, JSON.parse(fs.readFileSync(file, 'utf8')), undefined, undefined, async (graph) => {
      gain = graph.getOutput('g', 'result');
    });
    expect(gain).toBe(1);
    // Compiled modules land in the project's cache, not the derivative folder.
    expect(fs.existsSync(path.join(copy, '.cascade-cache', 'nodes'))).toBe(true);
    expect(fs.existsSync(path.join(copy, 'derivatives', 'brand', '.cascade-cache'))).toBe(false);
  }, 60_000);
});

describe('brand derivatives: lib pins', () => {
  const LIB = path.join(FIXTURE, 'lib');

  it('maps lib/<name>@N to the frozen folder, or to lib/<name>/ when it is version N', () => {
    expect(libVersion(FIXTURE, 'stages')).toBe(2);
    expect(libVersion(FIXTURE, 'nope')).toBeNull();
    expect(resolveLibTarget(FIXTURE, path.join(LIB, 'stages@1', 'value'))).toBe(path.join(LIB, 'stages@1', 'value'));
    expect(resolveLibTarget(FIXTURE, path.join(LIB, 'stages@2', 'value'))).toBe(path.join(LIB, 'stages', 'value'));
    expect(() => resolveLibTarget(FIXTURE, path.join(LIB, 'stages@3', 'value'))).toThrow(/no version 3 of lib\/stages: it has @1, @2/);
    expect(resolveLibTarget(FIXTURE, path.join(LIB, 'stages', 'value'))).toBe(path.join(LIB, 'stages', 'value'));
    // A derivative pin applies to unpinned imports only.
    expect(resolveLibTarget(FIXTURE, path.join(LIB, 'stages', 'value'), { stages: 1 })).toBe(path.join(LIB, 'stages@1', 'value'));
    expect(resolveLibTarget(FIXTURE, path.join(LIB, 'stages@2', 'value'), { stages: 1 })).toBe(path.join(LIB, 'stages', 'value'));
    expect(resolveLibTarget(FIXTURE, path.join(FIXTURE, 'nodes', 'gain'), { stages: 1 })).toBe(path.join(FIXTURE, 'nodes', 'gain'));
  });

  it('the Studio compile applies the derivative pin to its nodes, not to project nodes', async () => {
    const tint = await compileProjectModule(ProjectRoot.forGraph(GRAPH), 'tint');
    expect(tint.ok).toBe(true);
    expect(tint.code).toMatch(/VALUE = 10/);
    const level = await compileProjectModule(ProjectRoot.forGraph(GRAPH), 'level');
    expect(level.code).toMatch(/VALUE = 20/);
  });

  it('export builds resolve pins inside the project confinement', async () => {
    const entry = path.join(FIXTURE, 'derivatives', 'brand', 'nodes', 'tint', 'index.ts');
    const result = await build({ entryPoints: [entry], bundle: true, write: false, format: 'esm', logLevel: 'silent',
      plugins: [libPinsPlugin(FIXTURE), await staticRuntimePlugin(FIXTURE)] });
    expect(result.outputFiles[0]!.text).toMatch(/VALUE = 10/);
  });

  it('cascade run cooks pinned and current lib imports', async () => {
    const copy = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-derivative-libs-')));
    fs.cpSync(FIXTURE, copy, { recursive: true });
    const cook = async (file: string, node: string) => {
      let value: unknown;
      await runDeterministicProjectGraph(file, JSON.parse(fs.readFileSync(file, 'utf8')), undefined, undefined, async (graph) => {
        value = graph.getOutput(node, 'result');
      });
      return value;
    };
    expect(await cook(path.join(copy, 'derivatives', 'brand', 'brand.cascade'), 't')).toBe(10);
    expect(await cook(path.join(copy, 'core.cascade'), 'l')).toBe(20);
  }, 60_000);
});

describe('brand derivatives: Studio derivative mode', () => {
  it('?derivative=<id> scopes node lookups to that derivative, and its graph is listed', async () => {
    const project = ProjectRoot.fromArg(FIXTURE);
    expect(project.forDerivative(undefined)).toBe(project);
    const brand = project.forDerivative('brand');
    expect(brand).toBe(project.forDerivative('brand'));
    expect(brand.nodeModuleDir('tint')).toBe(path.join('derivatives', 'brand', 'nodes', 'tint'));
    expect(() => project.forDerivative('nope')).toThrow(/no derivative "nope"/);
    expect(await project.listGraphFiles()).toEqual(['core.cascade', 'derivatives/brand/brand.cascade']);
  });

  it('the browser loader adds the derivative to node requests', async () => {
    const { currentDerivative, withDerivative } = await import('@/engine/derivativeScope');
    expect(currentDerivative('?graph=a.cascade&derivative=brand')).toBe('brand');
    expect(currentDerivative('?graph=a.cascade')).toBeNull();
    expect(withDerivative('/api/nodes/compiled?module=a', 'brand')).toBe('/api/nodes/compiled?module=a&derivative=brand');
    expect(withDerivative('/api/nodes', null)).toBe('/api/nodes');
  });
});

describe('brand derivatives: exports, node writes and cascade open', () => {
  const copies: string[] = [];
  const copyFixture = () => {
    const copy = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-derivative-gaps-')));
    fs.cpSync(FIXTURE, copy, { recursive: true });
    // Its own repo, so the node write routes' auto-commit lands here and never in Cascade's.
    execFileSync('git', ['init', '-q'], { cwd: copy });
    copies.push(copy);
    return copy;
  };
  afterAll(() => { for (const copy of copies) fs.rmSync(copy, { recursive: true, force: true }); });

  it('a Studio export records the derivative it was made in, and ships its own nodes', async () => {
    const copy = copyFixture();
    const graph = path.join(copy, 'derivatives', 'brand', 'brand.cascade');
    const document = JSON.parse(fs.readFileSync(graph, 'utf8'));
    fs.writeFileSync(graph, JSON.stringify({ ...document, nodes: document.nodes.filter((node: { id: string }) => node.id === 't'),
      editor: { id: 'brand', parameters: [], outputs: [{ id: 'v', node: 't', port: 'result', format: 'json', view: true }] } }));
    fs.mkdirSync(path.join(copy, 'studio', 'assets'), { recursive: true });
    fs.writeFileSync(path.join(copy, 'studio', 'index.html'), '<html><head></head></html>');
    fs.writeFileSync(path.join(copy, 'studio', 'assets', 'app.js'), '');
    const { exportStudio } = await import('@/cli/studioExport');
    const { formatPlan } = await import('@/cli/editorExport');
    const { plan, manifest } = await exportStudio(graph, path.join(copy, 'out'), path.join(copy, 'studio'));
    const stamp = { id: 'brand', name: 'Brand', studioMode: 'Brand Mode', parent: 'core@1', parentGraph: 'core.cascade' };
    expect(plan.derivative).toEqual(stamp);
    const shown = { id: 'brand', name: 'Brand', studioMode: 'Brand Mode', parent: 'core@1', graph: plan.graph };
    expect(manifest.derivative).toEqual(shown);
    expect(JSON.parse(fs.readFileSync(path.join(copy, 'out', 'frozen-studio.json'), 'utf8')).derivative).toEqual(shown);
    expect(JSON.parse(fs.readFileSync(path.join(copy, 'out', 'export-manifest.json'), 'utf8')).derivative).toEqual(stamp);
    expect(formatPlan(plan)).toContain('Derivative Brand Mode (brand), from core@1');
    // tint lives only in the derivative's nodes/: found, and compiled with its lib pin.
    expect(manifest.compiled.tint).toMatch(/VALUE = 10/);

    // The frozen page answers /api/derivatives from the record, with no link to a parent graph it does not ship.
    const { frozenAnswer } = await import('@/editor/frozenAnswer');
    expect(frozenAnswer(manifest, 'GET', new URL('http://frozen.test/api/derivatives')).body).toEqual({
      derivatives: [shown], current: 'brand' });
    expect(shown.graph).toBe(manifest.graph.file);
    expect(frozenAnswer({ ...manifest, derivative: undefined }, 'GET', new URL('http://frozen.test/api/derivatives')).body).toEqual({ derivatives: [], current: null });
  }, 60_000);

  it('an export of a project graph records no derivative', async () => {
    const copy = copyFixture();
    const graph = path.join(copy, 'core.cascade');
    const document = JSON.parse(fs.readFileSync(graph, 'utf8'));
    fs.writeFileSync(graph, JSON.stringify({ ...document, editor: { id: 'core', parameters: [], outputs: [{ id: 'v', node: 'l', port: 'result', format: 'json', view: true }] } }));
    const { prepareExport } = await import('@/cli/editorExport');
    expect((await prepareExport(graph)).plan.derivative).toBeUndefined();
  }, 60_000);

  it('node write routes honour ?derivative=: an edit saves where the module resolves, a new module lands in the derivative', async () => {
    const copy = copyFixture();
    const { startServer } = await import('../server/src/index');
    // The Host guard checks the port it was given, so take a free one first.
    const probe = (await import('node:net')).createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const port = (probe.address() as { port: number }).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    const server = startServer(new ProjectRoot(copy), { port });
    await new Promise<void>((resolve) => server.once('listening', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('no address');
      const base = `http://127.0.0.1:${address.port}/api/nodes`;
      const send = (method: string, url: string, body: unknown) => fetch(`${base}${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        .then(async (res) => ({ status: res.status, body: await res.json() }));
      const read = (rel: string) => fs.readFileSync(path.join(copy, rel), 'utf8');

      // tint exists only in the derivative: the edit lands there, and nodes/tint is never created.
      expect(await send('PUT', '/tint/index.ts?derivative=brand', { content: '// brand tint\n' })).toMatchObject({ status: 200, body: { folder: 'derivatives/brand/nodes/tint' } });
      expect(read('derivatives/brand/nodes/tint/index.ts')).toBe('// brand tint\n');
      expect(fs.existsSync(path.join(copy, 'nodes', 'tint'))).toBe(false);
      // gain is in both layers: the derivative's copy is the one the read showed, so it is the one saved.
      expect((await send('PUT', '/gain/index.ts?derivative=brand', { content: '// brand gain\n' })).body.folder).toBe('derivatives/brand/nodes/gain');
      expect(read('nodes/gain/index.ts')).not.toBe('// brand gain\n');
      // Without the param, the project's own copy.
      expect((await send('PUT', '/gain/index.ts', { content: '// core gain\n' })).body.folder).toBe('nodes/gain');
      expect(read('derivatives/brand/nodes/gain/index.ts')).toBe('// brand gain\n');
      // A new module scaffolds in the derivative's nodes/ with the param, the project's without.
      expect((await send('POST', '?derivative=brand', { name: 'fresh' })).body).toMatchObject({ ok: true, folder: 'derivatives/brand/nodes/fresh' });
      expect(fs.existsSync(path.join(copy, 'derivatives', 'brand', 'nodes', 'fresh', 'index.ts'))).toBe(true);
      expect((await send('POST', '', { name: 'plain' })).body.folder).toBe('nodes/plain');
      // An unknown derivative is refused before anything is written.
      expect((await send('PUT', '/other/index.ts?derivative=nope', { content: 'x' })).status).toBe(400);
      expect(fs.existsSync(path.join(copy, 'nodes', 'other'))).toBe(false);
      // Every write committed to the copy's own repo.
      expect(execFileSync('git', ['log', '--format=%s'], { cwd: copy, encoding: 'utf8' })).toMatch(/Scaffold node plain/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 60_000);

  it("auto-commit lands in the project it is given, even under a git hook's GIT_DIR", async () => {
    const other = copyFixture();
    execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'base'], { cwd: other });
    const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-derivative-gitdir-')));
    copies.push(project);
    fs.writeFileSync(path.join(project, 'a.txt'), 'a');
    const { autoCommit } = await import('../server/src/git');
    process.env.GIT_DIR = path.join(other, '.git');
    try {
      expect((await autoCommit(project, 'Save a', ['a.txt'])).committed).toBe(true);
    } finally {
      delete process.env.GIT_DIR;
    }
    expect(execFileSync('git', ['log', '--format=%s'], { cwd: other, encoding: 'utf8' }).trim()).toBe('base');
    expect(execFileSync('git', ['log', '--format=%s'], { cwd: project, encoding: 'utf8' }).trim()).toBe('Save a');
  });

  it('cascade open adds the derivative to the URL for a graph inside one', async () => {
    const { openUrl } = await import('@/cli/viewCommands');
    const url = openUrl('http://127.0.0.1:5173', FIXTURE, GRAPH, { node: 't' });
    expect(url).toBe('http://127.0.0.1:5173/?graph=derivatives%2Fbrand%2Fbrand.cascade&derivative=brand&node=t');
    expect(new URL(url).searchParams.get('derivative')).toBe('brand');
    expect(openUrl('http://h', FIXTURE, path.join(FIXTURE, 'core.cascade'))).toBe('http://h/?graph=core.cascade');
  });
});
