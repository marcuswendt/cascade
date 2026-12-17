import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { derivativeOfGraph, listDerivatives, projectRootOf } from '../server/src/derivatives';
import { ProjectRoot } from '../server/src/project';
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
    expect(await project.listNodeModules()).toEqual(['gain', 'tint']);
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
