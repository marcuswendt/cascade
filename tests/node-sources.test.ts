/**
 * Node sources (cascade.json `"nodes": { "from": ["../commons"] }`): a project
 * searches another folder's nodes/ after its own, read-only, and names what it
 * finds there `project.<name>` like a local node (server/src/nodeSources.ts).
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readProjectManifest } from '../server/src/projectConfig';
import { nodeSourcesOf, projectNodeLayers } from '../server/src/nodeSources';
import { ProjectRoot } from '../server/src/project';
import { compileProjectModule } from '../server/src/compile';
import { projectModuleFile, runDeterministicProjectGraph } from '@/cli/projectRuntime';
import { findNode, formatNode } from '@/cli/helpCommand';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli', 'index.ts');
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

/** A fresh canonical tmp folder holding the named project folders. */
function workspace(): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-node-sources-')));
  roots.push(root);
  return root;
}

function write(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function project(dir: string, manifest: Record<string, unknown> = {}): string {
  write(path.join(dir, 'cascade.json'), JSON.stringify({ name: path.basename(dir), ...manifest }));
  return dir;
}

/** A definition-v1 node whose output is `VALUE` from the folder's lib/x.ts, or a literal. */
function node(dir: string, name: string, value: number | 'lib', label = name): void {
  const body = value === 'lib' ? 'import { VALUE } from "../../lib/x";\n' : `const VALUE = ${value};\n`;
  write(path.join(dir, 'nodes', name, 'index.ts'), `${body}
export const definition = {
  apiVersion: 1,
  runsOn: "portable",
  label: ${JSON.stringify(label)},
  outputs: { result: { kind: "data", type: "float" } }
} as const;

export function execute(node: any) {
  node.outputs.result.set(VALUE);
}
`);
}

describe('cascade.json nodes.from: the manifest', () => {
  it('parses relative folders, and refuses a non-object or an absolute path', () => {
    const ws = workspace();
    expect(readProjectManifest(project(path.join(ws, 'ok'), { nodes: { from: ['../commons', '../commons/'] } })).nodeSources).toEqual(['../commons']);
    expect(readProjectManifest(project(path.join(ws, 'none'))).nodeSources).toEqual([]);
    expect(() => readProjectManifest(project(path.join(ws, 'list'), { nodes: ['../commons'] }))).toThrow(/nodes must be an object/);
    expect(() => readProjectManifest(project(path.join(ws, 'text'), { nodes: '../commons' }))).toThrow(/nodes must be an object/);
    expect(() => readProjectManifest(project(path.join(ws, 'abs'), { nodes: { from: ['/Users/x/commons'] } }))).toThrow(/nodes\.from/);
    expect(() => readProjectManifest(project(path.join(ws, 'home'), { nodes: { from: ['~/commons'] } }))).toThrow(/nodes\.from/);
  });
});

describe('cascade.json nodes.from: search order', () => {
  it('searches the project first, so a local node wins on a name clash', async () => {
    const ws = workspace();
    const commons = project(path.join(ws, 'commons'));
    node(commons, 'tone', 1);
    node(commons, 'grain', 2);
    const proj = project(path.join(ws, 'proj'), { nodes: { from: ['../commons'] } });
    node(proj, 'tone', 3);
    const root = ProjectRoot.fromArg(proj);
    expect(root.nodeLayers).toEqual(['nodes', path.join(commons, 'nodes')]);
    expect(root.nodeModuleDir('tone')).toBe(path.join('nodes', 'tone'));
    expect(root.nodeModuleDir('grain')).toBe(path.join(commons, 'nodes', 'grain'));
    expect(await root.listNodeModules()).toEqual(['grain', 'tone']);
  });

  it('follows a chain A -> B -> C, direct sources first', () => {
    const ws = workspace();
    const c = project(path.join(ws, 'c'));
    const b = project(path.join(ws, 'b'), { nodes: { from: ['../c'] } });
    const a = project(path.join(ws, 'a'), { nodes: { from: ['../b'] } });
    expect(nodeSourcesOf(a).map((source) => source.root)).toEqual([b, c]);
    expect(projectNodeLayers(a)).toEqual(['nodes', path.join(b, 'nodes'), path.join(c, 'nodes')]);
    node(c, 'deep', 7);
    expect(ProjectRoot.fromArg(a).nodeModuleDir('deep')).toBe(path.join(c, 'nodes', 'deep'));
  });

  it('terminates on a cycle A <-> B and lists each source once', () => {
    const ws = workspace();
    const a = project(path.join(ws, 'a'), { nodes: { from: ['../b'] } });
    const b = project(path.join(ws, 'b'), { nodes: { from: ['../a', '../b'] } });
    expect(nodeSourcesOf(a).map((source) => source.root)).toEqual([b]);
    expect(nodeSourcesOf(b).map((source) => source.root)).toEqual([a]);
  });

  it('names a missing source clearly', () => {
    const ws = workspace();
    const proj = project(path.join(ws, 'proj'), { nodes: { from: ['../nowhere'] } });
    expect(() => nodeSourcesOf(proj)).toThrow(/nodes\.from in .*proj names \.\.\/nowhere, which does not exist/);
  });
});

describe('cascade.json nodes.from: imported nodes', () => {
  it("cook through the CLI runtime, their ../../lib imports resolving inside the source", async () => {
    const ws = workspace();
    const commons = project(path.join(ws, 'commons'));
    node(commons, 'level', 'lib');
    write(path.join(commons, 'lib', 'x.ts'), 'export const VALUE = 42;\n');
    const proj = project(path.join(ws, 'proj'), { nodes: { from: ['../commons'] } });
    const file = path.join(proj, 'main.cascade');
    const graph = { version: '0.2', nodes: [{ id: 'l', module: 'project.level', source: 'project', position: [0, 0], props: {} }] };
    write(file, JSON.stringify(graph));
    const resolved = await projectModuleFile(proj, { id: 'l' } as never, 'project.level', projectNodeLayers(proj));
    expect(resolved.file).toBe(path.join(commons, 'nodes', 'level', 'index.ts'));
    let value: unknown;
    await runDeterministicProjectGraph(file, graph, undefined, undefined, async (loaded) => {
      value = loaded.getOutput('l', 'result');
    });
    expect(value).toBe(42);
    // The Studio compile reads it from the source too.
    const compiled = await compileProjectModule(ProjectRoot.fromArg(proj), 'level');
    expect(compiled.ok).toBe(true);
    expect(compiled.code).toMatch(/42/);
  }, 60_000);

  it('are read-only: writes and scaffolds throw and leave the source untouched', async () => {
    const ws = workspace();
    const commons = project(path.join(ws, 'commons'));
    node(commons, 'tone', 1);
    const before = fs.readFileSync(path.join(commons, 'nodes', 'tone', 'index.ts'), 'utf8');
    const root = ProjectRoot.fromArg(project(path.join(ws, 'proj'), { nodes: { from: ['../commons'] } }));
    await expect(root.writeNodeModuleFile('tone', 'index.ts', '// overwritten')).rejects.toThrow(/project\.tone is imported read-only from \.\.\/commons/);
    await expect(root.writeNodeModuleFile('tone', 'extra.ts', '// new')).rejects.toThrow(/read-only/);
    await expect(root.ensureNodeModuleScaffold('tone')).rejects.toThrow(/copy it into nodes\/tone\//);
    expect(fs.readFileSync(path.join(commons, 'nodes', 'tone', 'index.ts'), 'utf8')).toBe(before);
    expect(fs.readdirSync(path.join(commons, 'nodes', 'tone'))).toEqual(['index.ts']);
    expect(fs.existsSync(path.join(root.root, 'nodes'))).toBe(false);
    // A new module still lands in the project's own nodes/.
    await root.ensureNodeModuleScaffold('fresh');
    expect(fs.existsSync(path.join(root.root, 'nodes', 'fresh', 'index.ts'))).toBe(true);
    expect(await root.readNodeModuleFile('tone')).toBe(before);
  });

  it('cascade help node marks where an imported node comes from', async () => {
    const ws = workspace();
    const commons = project(path.join(ws, 'commons'));
    node(commons, 'tone', 1, 'Tone');
    const proj = project(path.join(ws, 'proj'), { nodes: { from: ['../commons'] } });
    node(proj, 'own', 2, 'Own');
    const tone = await findNode('project.tone', proj);
    expect(tone).toMatchObject({ module: 'project.tone', source: 'project', from: '../commons' });
    expect(formatNode(tone!)).toMatch(/^project\.tone — Tone \(imported from \.\.\/commons, read-only\)/);
    const own = await findNode('project.own', proj);
    expect(own?.from).toBeUndefined();
    expect(formatNode(own!)).toMatch(/^project\.own — Own \(project node\)/);
    // The list marks `from` on imported nodes only.
    const listed = JSON.parse(execFileSync(process.execPath, ['--import', 'tsx', CLI, 'help', 'node', '--all', '--project', proj, '--json'], { encoding: 'utf8' }));
    const byModule = new Map(listed.data.nodes.map((entry: { module: string }) => [entry.module, entry]));
    expect(byModule.get('project.tone')).toMatchObject({ from: '../commons' });
    expect(byModule.get('project.own')).not.toHaveProperty('from');
  }, 60_000);
});
