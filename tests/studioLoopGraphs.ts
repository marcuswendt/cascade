/** One document, cooked by Studio and by the runtime, for the `studio-loop` tests. */
import { afterAll, beforeAll, expect, vi } from 'vitest';

import { Graph } from '@/nodes/Graph';
import { initializeNodeLibraries } from '@/nodes/initializeLibraries';
import { createRuntime } from '../packages/runtime/src/index.js';
import type { DefinitionNodeRegistration } from '../packages/runtime/src/types.js';
import { createNodeRuntimeHost } from '../packages/runtime/src/node.js';

export type Wire = [[string, number, string], [string, number, string]];
export const wire = (from: string, output: string, to: string, input: string, at = 0): Wire => [[from, 0, output], [to, at, input]];

export const loop = (inputs: object, props = {}) => ({ id: 'loop', module: 'cascade.core.Feedback', inputs, props });
export const within = (id: string, module: string, rest = {}) => ({ id, module, parent: 'loop', ...rest });
export const remap = { inMin: 0, inMax: 1, outMin: 1, outMax: 3 };

export type Entry = { id: string; module: string; parent?: string; props?: object; inputs?: object };
export type Outputs = Record<string, Record<string, unknown>>;

/** Opens a document as the app does and cooks it. */
export async function open(nodes: Entry[], connections: Wire[]): Promise<Graph> {
  // Studio reads the saved form, where inputs are a list.
  const saved = { version: '0.2', connections, nodes: nodes.map(node => ({
    source: 'stdlib', position: [0, 0], ...node,
    inputs: Object.entries((node as { inputs?: object }).inputs ?? {}).map(([name, defaultValue]) => ({ name, defaultValue })),
  })) };
  const graph = Graph.fromJSON(structuredClone(saved) as never) as Graph;
  // As the app loads a graph: wires bind once the ports exist.
  graph.restoreConnections();
  graph.markConnectionsSettled();
  await cook(graph);
  return graph;
}

export async function cook(graph: Graph): Promise<void> {
  await graph.execute();
  await graph.scheduler.flush();
}

export const unsettled = (graph: Graph) => graph.nodes
  .filter(node => node.error || node.cookState !== 'clean' || node.isDirty)
  .map(node => `${node.id} ${node.cookState}: ${node.error?.message}`);

export const output = (graph: Graph, id: string, name: string) => graph.getNode(id)!.outputs.find(port => port.name === name)!.value;

export const outputs = (graph: Graph): Outputs => Object.fromEntries(graph.nodes.map(node => [
  node.id, Object.fromEntries(node.outputs.map((port, index) => [node.type === 'Subnet' ? `output_${index}` : port.name, port.value])),
]));

/** Modules only these tests have, for both hosts. */
export const testModules = new Map<string, DefinitionNodeRegistration>();

/** The same document in the runtime, read at the ports Studio has. */
export async function headless(nodes: Entry[], connections: Wire[], ports: Outputs): Promise<Outputs> {
  const runtime = createRuntime({ host: createNodeRuntimeHost({ modules: { resolve: async id => testModules.get(id) ?? null } }) });
  const graph = await runtime.load(structuredClone({ version: '0.2', nodes, connections }) as never);
  const run = await graph.run();
  expect(run.diagnostics).toEqual([]);
  const values = Object.fromEntries(Object.entries(ports).map(([id, names]) => [
    id, Object.fromEntries(Object.keys(names).map(name => [name, graph.getOutput(id, name)])),
  ]));
  await runtime.dispose();
  return values;
}

/** Cooks one document in both hosts and returns each node's outputs from each. */
export async function both(nodes: Entry[], connections: Wire[]) {
  const graph = await open(nodes, connections);
  expect(unsettled(graph)).toEqual([]);
  const studio = outputs(graph);
  return { studio, runtime: await headless(nodes, connections, studio), graph };
}

/** Types a value into an unwired input, as the Inspector does. */
export function edit(graph: Graph, id: string, name: string, value: unknown): void {
  const node = graph.getNode(id)!;
  node.inputs.find(port => port.name === name)!.value = value;
  node.markDirty();
}

/** Counts how often a node cooks from here on. */
export function cooksOf(graph: Graph, id: string): { count: number } {
  const node = graph.getNode(id)! as unknown as { nodeFunction: (...args: unknown[]) => unknown };
  const run = node.nodeFunction;
  const counter = { count: 0 };
  node.nodeFunction = (...args) => { counter.count += 1; return run(...args); };
  return counter;
}

/**
 * Long enough for a box that marks itself stale to be caught cooking again.
 * Never by `flush`, which is an explicit request and retries a failed node.
 */
export const idle = async (graph: Graph) => {
  for (let turn = 0; turn < 5; turn++) {
    await new Promise(resolve => setTimeout(resolve, 10));
    await graph.scheduler.whenIdle();
  }
};

/** What each of these test files needs before its first graph. */
export function useStudioLibraries(): void {
  beforeAll(async () => {
    // Subnets look for pictures among their outputs, and node has neither class.
    vi.stubGlobal('HTMLCanvasElement', class {});
    vi.stubGlobal('HTMLImageElement', class {});
    await initializeNodeLibraries();
  });
  afterAll(() => { vi.unstubAllGlobals(); });
}
