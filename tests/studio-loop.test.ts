/**
 * A Feedback box gives the same values in Studio as in the runtime: one
 * document, cooked by both. How the box is scheduled is `loop-boxes.test.ts`.
 */
import { beforeAll, describe, expect, it } from 'vitest';

import { Graph } from '@/nodes/Graph';
import { initializeNodeLibraries } from '@/nodes/initializeLibraries';
import { createRuntime } from '../packages/runtime/src/index.js';
import { createNodeRuntimeHost } from '../packages/runtime/src/node.js';

type Wire = [[string, number, string], [string, number, string]];
const wire = (from: string, output: string, to: string, input: string, at = 0): Wire => [[from, 0, output], [to, at, input]];

const loop = (inputs: object, props = {}) => ({ id: 'loop', module: 'cascade.core.Feedback', inputs, props });
const within = (id: string, module: string, rest = {}) => ({ id, module, parent: 'loop', ...rest });
const remap = { inMin: 0, inMax: 1, outMin: 1, outMax: 3 };

/** Cooks one document in both hosts and returns each node's outputs from each. */
async function both(nodes: { id: string; module: string }[], connections: Wire[]) {
  const document = { version: '0.2', nodes, connections };
  // Studio reads the saved form, where inputs are a list.
  const saved = { ...document, nodes: nodes.map(node => ({
    source: 'stdlib', position: [0, 0], ...node,
    inputs: Object.entries((node as { inputs?: object }).inputs ?? {}).map(([name, defaultValue]) => ({ name, defaultValue })),
  })) };
  const studio = Graph.fromJSON(structuredClone(saved) as never) as Graph;
  // As the app loads a graph: wires bind once the ports exist.
  studio.restoreConnections();
  studio.markConnectionsSettled();
  await studio.execute();
  await studio.scheduler.flush();
  expect(studio.nodes.filter(node => node.error || node.cookState !== 'clean').map(node => `${node.id} ${node.cookState}: ${node.error?.message}`)).toEqual([]);

  const runtime = createRuntime({ host: createNodeRuntimeHost({ modules: { resolve: async () => null } }) });
  const headless = await runtime.load(structuredClone(document) as never);
  const run = await headless.run();
  expect(run.diagnostics).toEqual([]);
  const read = (output: (id: string, name: string) => unknown) => Object.fromEntries(nodes.map(({ id }) => [
    id, Object.fromEntries(studio.getNode(id)!.outputs.map(port => [port.name, output(id, port.name)])),
  ]));
  const result = {
    studio: read((id, name) => studio.getNode(id)!.outputs.find(port => port.name === name)!.value),
    runtime: read((id, name) => headless.getOutput(id, name)),
    graph: studio,
  };
  await runtime.dispose();
  return result;
}

describe('a Feedback box in Studio and in the runtime', () => {
  beforeAll(async () => { await initializeNodeLibraries(); });

  it('carries a number through its steps', async () => {
    const result = await both([
      loop({ initial: 1, steps: 3 }, { history: 2 }),
      within('previous', 'cascade.core.Previous'),
      within('body', 'cascade.core.Remap', { inputs: remap }),
      within('out', 'cascade.core.Output', { props: { outputIndex: 0 } }),
    ], [wire('previous', 'value', 'body', 'value'), wire('body', 'result', 'out', 'input')]);
    expect(result.runtime.loop.result).not.toBe(1);
    expect(result.studio).toEqual(result.runtime);
    expect(result.graph.nodes.every(node => node.cookState === 'clean' && !node.isDirty)).toBe(true);
  });

  it('carries geometry through its steps', async () => {
    const result = await both([
      { id: 'grid', module: 'cascade.geo.Grid' },
      loop({ steps: 3 }),
      within('previous', 'cascade.core.Previous'),
      within('body', 'cascade.geo.Transform', { inputs: { translate: [1, 0, 0] } }),
      within('out', 'cascade.core.Output', { props: { outputIndex: 0 } }),
    ], [
      wire('grid', 'geometry', 'loop', 'initial'),
      wire('previous', 'value', 'body', 'geometry'),
      wire('body', 'geometry', 'out', 'input'),
    ]);
    expect(result.runtime.loop.result).not.toEqual(result.runtime.grid.geometry);
    expect(result.studio).toEqual(result.runtime);
  });
});
