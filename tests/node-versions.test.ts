import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateNodeDefinition } from '../packages/contracts/src/index';
import { parseModuleVersion } from '../packages/runtime/src/nodeVersions';
import { formatCompactJSON } from '../packages/contracts/src/index';
import { inspectProjectGraph, moduleDefinitions, validateProjectGraph } from '@/cli/projectRuntime';
import { rewriteAliasedGraph } from '@/cli/nodeAliases';
import { ProjectRoot } from '../server/src/project';
import { compileProjectModule } from '../server/src/compile';
import { missingProjectModules } from '@/editor/projectMismatch';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

/** A node whose output says which copy ran, so a test can tell versions apart. */
const source = (version: number | null, gain: number) => `
export const definition = {
  apiVersion: 1,
  runsOn: 'portable',${version === null ? '' : `\n  version: ${version},`}
  outputs: { result: { kind: 'data', type: 'float' } }
} as const;
export function execute(context) { context.outputs.result.set(${gain}); }
`;

/** nodes/Volume is the current version 3, nodes/Volume@2 a frozen copy of 2. */
function project(current: number | null = 3) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-versions-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'nodes', 'Volume'), { recursive: true });
  fs.mkdirSync(path.join(root, 'nodes', 'Volume@2'), { recursive: true });
  fs.writeFileSync(path.join(root, 'nodes', 'Volume', 'index.ts'), source(current, 30));
  fs.writeFileSync(path.join(root, 'nodes', 'Volume@2', 'index.ts'), source(2, 20));
  fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({ name: 'versions' }));
  return { root, file: path.join(root, 'index.cascade') };
}

const graph = (...modules: string[]) => ({
  version: '0.2',
  nodes: modules.map((module, index) => ({ id: `n${index}`, module, props: {} })),
  connections: [],
});

describe('node version pins', () => {
  it('parses name@N and leaves a bare id (and a scoped name) alone', () => {
    expect(parseModuleVersion('project.pulse-volume@2')).toEqual({ name: 'project.pulse-volume', version: 2 });
    expect(parseModuleVersion('project.pulse-volume')).toEqual({ name: 'project.pulse-volume', version: null });
    expect(parseModuleVersion('project.x@0').version).toBeNull();
    expect(parseModuleVersion('project.x@beta').version).toBeNull();
  });

  it('accepts a positive integer definition version and refuses anything else', () => {
    const base = { apiVersion: 1, runsOn: 'portable' };
    expect(validateNodeDefinition({ ...base, version: 3 })).toEqual([]);
    for (const version of [0, -1, 1.5, '2'])
      expect(validateNodeDefinition({ ...base, version }).map((d) => d.code)).toEqual(['definition/invalid-version']);
  });

  it('resolves a bare name to the current version, @N to the frozen copy, and @current to the current folder', () => {
    const { root } = project();
    const projectRoot = ProjectRoot.fromArg(root);
    expect(projectRoot.nodeModuleDir('Volume')).toBe(path.join('nodes', 'Volume'));
    expect(projectRoot.nodeModuleDir('Volume@2')).toBe(path.join('nodes', 'Volume@2'));
    expect(projectRoot.nodeModuleDir('Volume@3')).toBe(path.join('nodes', 'Volume'));
  });

  it('treats a definition without version as version 1', () => {
    const { root } = project(null);
    expect(ProjectRoot.fromArg(root).nodeModuleDir('Volume@1')).toBe(path.join('nodes', 'Volume'));
  });

  it('refuses a missing version, naming the versions there are', async () => {
    const { root, file } = project();
    expect(() => ProjectRoot.fromArg(root).nodeModuleDir('Volume@4')).toThrow(/node\/missing-version.*@2, @3 \(current @3\)/);
    expect(() => ProjectRoot.fromArg(root).nodeModuleDir('Nothing@1')).toThrow(/node\/missing-version.*nodes\/Nothing\/ does not exist/);
    await expect(validateProjectGraph(file, graph('project.Volume@4'))).rejects.toThrow(/node\/missing-version/);
    const compiled = await compileProjectModule(ProjectRoot.fromArg(root), 'Volume@4');
    expect(compiled.ok).toBe(false);
    expect(compiled.errors.join('\n')).toContain('node/missing-version');
  });

  it('refuses a frozen copy whose definition declares another version', () => {
    const { root } = project();
    fs.writeFileSync(path.join(root, 'nodes', 'Volume@2', 'index.ts'), source(5, 20));
    expect(() => ProjectRoot.fromArg(root).nodeModuleDir('Volume@2')).toThrow(/node\/version-mismatch/);
  });

  it('loads a pinned node and the current one side by side in one graph', async () => {
    const { file } = project();
    const inspected = await inspectProjectGraph(file, graph('project.Volume', 'project.Volume@2', 'project.Volume@3'));
    expect(inspected.deterministic).toBe(true);
    expect(inspected.nodes.map((node: any) => node.module)).toEqual(['project.Volume', 'project.Volume@2', 'project.Volume@3']);
    expect(inspected.nodes.map((node: any) => node.definition.version)).toEqual([3, 2, 3]);
  });

  it('compiles the frozen copy for Studio, and Studio does not call a served pin a wrong-project module', async () => {
    const { root } = project();
    const compiled = await compileProjectModule(ProjectRoot.fromArg(root), 'Volume@2');
    expect(compiled.ok).toBe(true);
    expect(compiled.code).toContain('20');
    expect(missingProjectModules(graph('project.Volume@3', 'project.Other@1'), ['Volume', 'Volume@2'])).toEqual(['project.Other@1']);
  });

  it('round-trips a graph without pins byte for byte, and keeps a pin as written', async () => {
    const { file } = project();
    for (const document of [graph('project.Volume'), graph('project.Volume@2', 'project.Volume@3')]) {
      const text = `${formatCompactJSON(JSON.stringify(document))}\n`;
      fs.writeFileSync(file, text);
      await validateProjectGraph(file, JSON.parse(text));
      // `cascade check --fix` is the one thing that rewrites a graph on load: a pin is not something to fix.
      expect(await rewriteAliasedGraph(file, moduleDefinitions)).toBe(false);
      expect(fs.readFileSync(file, 'utf8')).toBe(text);
    }
  });
});
