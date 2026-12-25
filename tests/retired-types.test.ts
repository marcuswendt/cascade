import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { canConnectTypes, CORE_TYPES, validateNodeDefinition } from '../packages/contracts/src/index';
import { boundaryType, TYPE_CHOICES } from '@/types/coreTypes';
import { diagnoseGraph, openProjectGraph } from '@/cli/projectRuntime';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const makeMesh = `
export const definition = {
  apiVersion: 1,
  runsOn: 'portable',
  outputs: { result: { kind: 'data', type: 'mesh' } },
} as const;
export function execute(context) { context.outputs.result.set({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] }); }
`;
const passMesh = `
export const definition = {
  apiVersion: 1,
  runsOn: 'portable',
  inputs: { source: { kind: 'data', type: 'mesh' } },
  outputs: { result: { kind: 'data', type: 'mesh' } },
} as const;
export function execute(context) { context.outputs.result.set(context.inputs.source); }
`;

function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-retired-types-'));
  roots.push(root);
  for (const [name, source] of [['MakeMesh', makeMesh], ['PassMesh', passMesh]]) {
    fs.mkdirSync(path.join(root, 'nodes', name), { recursive: true });
    fs.writeFileSync(path.join(root, 'nodes', name, 'index.ts'), source);
  }
  fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({ name: 'retired-types' }));
  return path.join(root, 'index.cascade');
}

// A subnet whose boundaries were saved as `mesh`, between two project nodes that declare it.
const document = {
  version: '0.2',
  nodes: [
    { id: 'make', module: 'project.MakeMesh' },
    { id: 'net', module: 'cascade.core.Subnet' },
    { id: 'in', module: 'cascade.core.Input', parent: 'net', props: { inputIndex: 0, dataType: 'mesh' } },
    { id: 'out', module: 'cascade.core.Output', parent: 'net', props: { outputIndex: 0, dataType: 'mesh' } },
    { id: 'pass', module: 'project.PassMesh' },
  ],
  connections: [
    { source: { nodeId: 'make', outputName: 'result' }, target: { nodeId: 'net', inputName: 'input_0' } },
    { source: { nodeId: 'in', outputName: 'output' }, target: { nodeId: 'out', inputName: 'input' } },
    { source: { nodeId: 'net', outputName: 'output_0' }, target: { nodeId: 'pass', inputName: 'source' } },
  ],
};

describe('the retired mesh type', () => {
  it('is no longer offered, and a saved one keeps its name and its connections', () => {
    expect(CORE_TYPES).not.toContain('mesh');
    expect(TYPE_CHOICES.map((choice) => choice.value)).not.toContain('mesh');
    expect(boundaryType('mesh')).toBe('mesh');
    expect(boundaryType('toString')).toBe('any');
    expect(canConnectTypes('mesh', 'mesh')).toBe(true);
    expect(canConnectTypes('mesh', 'geometry')).toBe(false);
    expect(validateNodeDefinition({ apiVersion: 1, runsOn: 'portable', inputs: { a: { kind: 'data', type: 'mesh' } } })).toEqual([]);
  });

  it('loads and passes values through, with a warning per declaration that names geometry', async () => {
    const file = project();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const opened = await openProjectGraph(file, document);
    try {
      const cooked = await opened.cook('pass');
      expect(cooked.outputs.get('pass')?.get('result')).toEqual({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] });
    } finally {
      await opened.dispose();
    }
    const printed = warn.mock.calls.map((call) => String(call[0])).filter((text) => text.includes('node/deprecated-type'));
    expect(printed).toHaveLength(5);
    for (const text of printed) expect(text).toContain('declare "geometry" instead');

    const diagnosed = await diagnoseGraph(file, document);
    expect(diagnosed.errors).toEqual([]);
    expect(diagnosed.warnings.filter((text) => text.includes('node/deprecated-type'))).toEqual(printed);
  });
});
