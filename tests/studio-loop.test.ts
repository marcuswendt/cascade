/**
 * A loop box gives the same values in Studio as in the runtime: one
 * document, cooked by both. How the box is scheduled is `loop-boxes.test.ts`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { Graph } from '@/nodes/Graph';
import { registerDefinitionNodes } from '@/nodes/definition/DefinitionNode';
import { moduleNodeFunction } from '@/nodes/definition/projectDefinition';
import { initializeNodeLibraries } from '@/nodes/initializeLibraries';
import { exportStudio } from '../src/cli/studioExport.js';
import { GeometryBuilder, createRuntime, readAttribute } from '../packages/runtime/src/index.js';
import type { Geometry } from '../packages/contracts/src/index.js';
import type { DefinitionNodeRegistration } from '../packages/runtime/src/types.js';
import { createNodeRuntimeHost } from '../packages/runtime/src/node.js';

type Wire = [[string, number, string], [string, number, string]];
const wire = (from: string, output: string, to: string, input: string, at = 0): Wire => [[from, 0, output], [to, at, input]];

const loop = (inputs: object, props = {}) => ({ id: 'loop', module: 'cascade.core.Feedback', inputs, props });
const within = (id: string, module: string, rest = {}) => ({ id, module, parent: 'loop', ...rest });
const remap = { inMin: 0, inMax: 1, outMin: 1, outMax: 3 };

type Entry = { id: string; module: string };
type Outputs = Record<string, Record<string, unknown>>;

/** Opens a document as the app does and cooks it. */
async function open(nodes: Entry[], connections: Wire[]): Promise<Graph> {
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

async function cook(graph: Graph): Promise<void> {
  await graph.execute();
  await graph.scheduler.flush();
}

const unsettled = (graph: Graph) => graph.nodes
  .filter(node => node.error || node.cookState !== 'clean' || node.isDirty)
  .map(node => `${node.id} ${node.cookState}: ${node.error?.message}`);

const output = (graph: Graph, id: string, name: string) => graph.getNode(id)!.outputs.find(port => port.name === name)!.value;

const outputs = (graph: Graph): Outputs => Object.fromEntries(graph.nodes.map(node => [
  node.id, Object.fromEntries(node.outputs.map((port, index) => [node.type === 'Subnet' ? `output_${index}` : port.name, port.value])),
]));

/** Modules only these tests have, for both hosts. */
const testModules = new Map<string, DefinitionNodeRegistration>();

/** The same document in the runtime, read at the ports Studio has. */
async function headless(nodes: Entry[], connections: Wire[], ports: Outputs): Promise<Outputs> {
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
async function both(nodes: Entry[], connections: Wire[]) {
  const graph = await open(nodes, connections);
  expect(unsettled(graph)).toEqual([]);
  const studio = outputs(graph);
  return { studio, runtime: await headless(nodes, connections, studio), graph };
}

/** Types a value into an unwired input, as the Inspector does. */
function edit(graph: Graph, id: string, name: string, value: unknown): void {
  const node = graph.getNode(id)!;
  node.inputs.find(port => port.name === name)!.value = value;
  node.markDirty();
}

/** Counts how often a node cooks from here on. */
function cooksOf(graph: Graph, id: string): { count: number } {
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
const idle = async (graph: Graph) => {
  for (let turn = 0; turn < 5; turn++) {
    await new Promise(resolve => setTimeout(resolve, 10));
    await graph.scheduler.whenIdle();
  }
};

describe('a loop box in Studio and in the runtime', () => {
  beforeAll(async () => {
    // Subnets look for pictures among their outputs, and node has neither class.
    vi.stubGlobal('HTMLCanvasElement', class {});
    vi.stubGlobal('HTMLImageElement', class {});
    await initializeNodeLibraries();
  });
  afterAll(() => { vi.unstubAllGlobals(); });

  it('carries a number through its steps', async () => {
    const result = await both([
      loop({ initial: 1, steps: 3 }, { history: 2 }),
      within('previous', 'cascade.core.Previous'),
      within('body', 'cascade.core.Remap', { inputs: remap }),
      within('out', 'cascade.core.Output', { props: { outputIndex: 0 } }),
    ], [wire('previous', 'value', 'body', 'value'), wire('body', 'result', 'out', 'input')]);
    expect(result.runtime.loop.result).not.toBe(1);
    expect(result.studio).toEqual(result.runtime);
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

  /** previous -> body -> out, with the body's outMax wired from outside. */
  const wiredFromOutside = (outMax: number): [Entry[], Wire[]] => [[
    { id: 'source', module: 'cascade.core.Remap', inputs: { ...remap, value: 1, outMax } } as Entry,
    loop({ initial: 1, steps: 3 }),
    within('previous', 'cascade.core.Previous'),
    within('body', 'cascade.core.Remap', { inputs: { inMin: 0, inMax: 1, outMin: 1 } }),
    within('out', 'cascade.core.Output', { props: { outputIndex: 0 } }),
  ], [
    wire('previous', 'value', 'body', 'value'),
    wire('source', 'result', 'body', 'outMax', 4),
    wire('body', 'result', 'out', 'input'),
  ]];

  it('reads a wire from outside into a member, and follows it when it changes', async () => {
    const result = await both(...wiredFromOutside(3));
    expect(result.studio).toEqual(result.runtime);

    const cooks = cooksOf(result.graph, 'loop');
    edit(result.graph, 'source', 'outMax', 5);
    await cook(result.graph);
    expect(unsettled(result.graph)).toEqual([]);
    const [nodes, wires] = wiredFromOutside(5);
    const expected = await headless(nodes, wires, result.studio);
    expect(expected.loop.result).not.toEqual(result.runtime.loop.result);
    expect(outputs(result.graph)).toEqual(expected);
    expect(cooks.count).toBe(1);
  });

  it('cooks the box once for an edit to a node inside it', async () => {
    const [nodes, wires] = wiredFromOutside(3);
    const graph = await open(nodes, wires);
    const cooks = cooksOf(graph, 'loop');
    edit(graph, 'body', 'outMin', 2);
    await cook(graph);
    await idle(graph);
    expect(cooks.count).toBe(1);
    expect(unsettled(graph)).toEqual([]);
    const edited = nodes.map(node => node.id === 'body' ? { ...node, inputs: { inMin: 0, inMax: 1, outMin: 2 } } : node);
    expect(outputs(graph)).toEqual(await headless(edited, wires, outputs(graph)));
  });

  it('runs a Feedback inside a Feedback', async () => {
    const result = await both([
      loop({ initial: 1, steps: 2 }, { history: 2 }),
      within('previous', 'cascade.core.Previous'),
      within('inner', 'cascade.core.Feedback', { inputs: { steps: 3 }, props: { history: 3 } }),
      { id: 'innerPrevious', module: 'cascade.core.Previous', parent: 'inner' } as Entry,
      { id: 'innerBody', module: 'cascade.core.Remap', parent: 'inner', inputs: remap } as Entry,
      { id: 'innerOut', module: 'cascade.core.Output', parent: 'inner', props: { outputIndex: 0 } } as Entry,
      within('out', 'cascade.core.Output', { props: { outputIndex: 0 } }),
    ], [
      wire('previous', 'value', 'inner', 'initial'),
      wire('innerPrevious', 'value', 'innerBody', 'value'),
      wire('innerBody', 'result', 'innerOut', 'input'),
      wire('inner', 'result', 'out', 'input'),
    ]);
    expect(result.runtime.loop.result).toBe(127);
    expect(result.studio).toEqual(result.runtime);
  });

  it('runs a subnet inside a Feedback, without its publish starting another cook', async () => {
    const graph = await open([
      loop({ initial: 1, steps: 3 }),
      within('previous', 'cascade.core.Previous'),
      within('net', 'cascade.core.Subnet'),
      { id: 'netIn', module: 'cascade.core.Input', parent: 'net', props: { inputIndex: 0, inputName: 'amount' } } as Entry,
      { id: 'netBody', module: 'cascade.core.Remap', parent: 'net', inputs: remap } as Entry,
      { id: 'netOut', module: 'cascade.core.Output', parent: 'net', props: { outputIndex: 0, outputName: 'scaled' } } as Entry,
      within('out', 'cascade.core.Output', { props: { outputIndex: 0 } }),
    ], [
      wire('previous', 'value', 'net', 'amount'),
      wire('netIn', 'output', 'netBody', 'value'),
      wire('netBody', 'result', 'netOut', 'input'),
      wire('net', 'scaled', 'out', 'input'),
    ]);
    expect(unsettled(graph)).toEqual([]);
    expect(output(graph, 'loop', 'result')).toBe(15);
    expect(output(graph, 'net', 'scaled')).toBe(15);
    expect(output(graph, 'netIn', 'output')).toBe(7);

    const cooks = cooksOf(graph, 'loop');
    await idle(graph);
    expect(cooks.count).toBe(0);
    let edits = 0;
    graph.scheduler.onEdit(() => { edits += 1; });
    edit(graph, 'netBody', 'outMax', 4);
    await cook(graph);
    await idle(graph);
    expect(edits).toBe(1);
    expect(cooks.count).toBe(1);
    expect(output(graph, 'loop', 'result')).toBe(40);
    expect(unsettled(graph)).toEqual([]);
  });

  it('clears its contents at zero steps', async () => {
    const [nodes, wires] = wiredFromOutside(3);
    const graph = await open(nodes, wires);
    expect(output(graph, 'body', 'result')).toBeDefined();
    const cooks = cooksOf(graph, 'loop');
    edit(graph, 'loop', 'steps', 0);
    await cook(graph);
    await idle(graph);
    expect(output(graph, 'loop', 'result')).toBe(1);
    expect(output(graph, 'body', 'result')).toBeUndefined();
    expect(cooks.count).toBe(1);
    expect(unsettled(graph)).toEqual([]);
  });

  it('settles its contents while bypassed, and cooks them again after', async () => {
    const [nodes, wires] = wiredFromOutside(3);
    const graph = await open(nodes, wires);
    const before = outputs(graph);
    const cooks = cooksOf(graph, 'loop');
    graph.getNode('loop')!.setBypass(true);
    await cook(graph);
    await idle(graph);
    expect(cooks.count).toBe(1);
    expect(unsettled(graph)).toEqual([]);
    graph.getNode('loop')!.setBypass(false);
    await cook(graph);
    expect(outputs(graph)).toEqual(before);
    expect(unsettled(graph)).toEqual([]);
  });

  /** Moves a grid along x each step, then along y with a node that can be bypassed. */
  const twoMoves = (rest: object): [Entry[], Wire[]] => [[
    { id: 'grid', module: 'cascade.geo.Grid' },
    loop({ steps: 3 }),
    within('previous', 'cascade.core.Previous'),
    within('along', 'cascade.geo.Transform', { inputs: { translate: [1, 0, 0] } }),
    within('up', 'cascade.geo.Transform', { inputs: { translate: [0, 1, 0] }, ...rest }),
    within('out', 'cascade.core.Output', { props: { outputIndex: 0 } }),
  ], [
    wire('grid', 'geometry', 'loop', 'initial'),
    wire('previous', 'value', 'along', 'geometry'),
    wire('along', 'geometry', 'up', 'geometry'),
    wire('up', 'geometry', 'out', 'input'),
  ]];

  it('passes through a bypassed node, and back', async () => {
    const graph = await open(...twoMoves({}));
    const moved = output(graph, 'loop', 'result');
    graph.getNode('up')!.setBypass(true);
    await cook(graph);
    expect(unsettled(graph)).toEqual([]);
    // The runtime cooks a bypassed node that makes no texture, so standing still says the same there.
    const [nodes, wires] = twoMoves({ inputs: { translate: [0, 0, 0] } });
    const expected = await headless(nodes, wires, outputs(graph));
    expect(expected.loop.result).not.toEqual(moved);
    expect(output(graph, 'loop', 'result')).toEqual(expected.loop.result);
    expect(output(graph, 'up', 'geometry')).toEqual(output(graph, 'along', 'geometry'));
    graph.getNode('up')!.setBypass(false);
    await cook(graph);
    expect(output(graph, 'loop', 'result')).toEqual(moved);
  });

  it('gives a bypassed node with nothing to pass on no value', async () => {
    const [nodes, wires] = wiredFromOutside(3);
    const graph = await open([
      ...nodes, within('aside', 'cascade.core.Remap', { inputs: { ...remap, value: 1 }, bypass: true }),
    ], wires);
    expect(unsettled(graph)).toEqual([]);
    expect(output(graph, 'aside', 'result')).toBeUndefined();
  });

  it('blames the node that cannot work without the value a bypass took away', async () => {
    const [nodes, wires] = wiredFromOutside(3);
    const graph = await open([
      ...nodes,
      within('aside', 'cascade.core.Remap', { inputs: { ...remap, value: 1 }, bypass: true }),
      within('after', 'cascade.core.Remap', { inputs: remap }),
    ], [...wires, wire('aside', 'result', 'after', 'value')]);
    expect(graph.getNode('after')!.error?.message).toContain('result is not a valid float');
    expect(graph.getNode('aside')!.error).toBeNull();
  });

  it('leaves out the contents of a bypassed inner box', async () => {
    const graph = await open([
      loop({ initial: 1, steps: 2 }),
      within('previous', 'cascade.core.Previous'),
      within('body', 'cascade.core.Remap', { inputs: remap }),
      within('inner', 'cascade.core.Feedback', { inputs: { steps: 3 }, bypass: true }),
      { id: 'innerPrevious', module: 'cascade.core.Previous', parent: 'inner' } as Entry,
      { id: 'innerOut', module: 'cascade.core.Output', parent: 'inner', props: { outputIndex: 0 } } as Entry,
      within('out', 'cascade.core.Output', { props: { outputIndex: 0 } }),
    ], [
      wire('previous', 'value', 'body', 'value'),
      wire('body', 'result', 'inner', 'initial'),
      wire('innerPrevious', 'value', 'innerOut', 'input'),
      wire('body', 'result', 'out', 'input'),
    ]);
    const cooks = cooksOf(graph, 'loop');
    await idle(graph);
    expect(cooks.count).toBe(0);
    expect(unsettled(graph)).toEqual([]);
    expect(output(graph, 'loop', 'result')).toBe(7);
    expect(output(graph, 'inner', 'result')).toBeUndefined();
    graph.getNode('inner')!.setBypass(false);
    await cook(graph);
    expect(output(graph, 'inner', 'result')).toBe(7);
    expect(output(graph, 'innerPrevious', 'value')).toBe(7);
  });

  describe('a For Each box', () => {
    /** Triangles ten apart, named, then points no face uses. */
    function triangles(names: string[], loose = 0): Geometry {
      const builder = new GeometryBuilder({ positionSize: 3 });
      names.forEach((_, face) => {
        for (const [x, y] of [[0, 0], [1, 0], [0, 1]]) builder.addPoint(face * 10 + x, y, 0);
        builder.addPrimitive([face * 3, face * 3 + 1, face * 3 + 2], { closed: true });
      });
      for (let point = 0; point < loose; point += 1) builder.addPoint(1000 + point, 0, 0);
      builder.setStringAttribute('primitive', 'name', names);
      builder.setDetail('source', 'test');
      return builder.build();
    }
    const xs = (geometry: unknown) => Array.from({ length: (geometry as Geometry).pointCount },
      (_, point) => (readAttribute((geometry as Geometry).point.P, point) as number[])[0]);

    let given: Geometry;
    /** What a piece becomes; its number of calls is how many pieces ran. */
    let work: (piece: unknown, index: number) => unknown;
    let calls = 0;
    const any = { kind: 'data', type: 'any', default: null };
    const module = (moduleId: string, definition: object, execute: (context: any) => void) => testModules.set(moduleId, {
      kind: 'definition-v1', moduleId, definition: { apiVersion: 1, runsOn: 'portable', ...definition }, loadExecute: async () => execute,
    } as unknown as DefinitionNodeRegistration);
    beforeAll(() => {
      module('cascade.eachtest.Given', { outputs: { geometry: { kind: 'data', type: 'geometry' } } }, ({ outputs }) => outputs.geometry.set(given));
      module('cascade.eachtest.Body', { inputs: { piece: any, index: any }, outputs: { result: { kind: 'data', type: 'any' } } },
        ({ inputs, outputs }) => { calls += 1; outputs.result.set(work(inputs.piece, inputs.index)); });
      registerDefinitionNodes([...testModules.values()]);
    });
    beforeEach(() => { given = triangles(['b', 'a', 'b'], 1); work = piece => piece; calls = 0; });
    afterEach(() => { vi.restoreAllMocks(); });

    const inside = (parent: string, id: string, module: string, rest = {}) => ({ id, module, parent, ...rest });
    const move = { inputs: { translate: [1, 0, 0] } };
    const each = (props = {}): [Entry[], Wire[]] => [[
      { id: 'given', module: 'cascade.eachtest.Given' },
      { id: 'each', module: 'cascade.geo.ForEach', props } as Entry,
      inside('each', 'piece', 'cascade.geo.Piece'),
      inside('each', 'body', 'cascade.eachtest.Body'),
      inside('each', 'out', 'cascade.core.Output', { props: { outputIndex: 0 } }),
    ], [
      wire('given', 'geometry', 'each', 'geometry'),
      wire('piece', 'geometry', 'body', 'piece'),
      [['piece', 1, 'index'], ['body', 1, 'index']],
      wire('body', 'result', 'out', 'input'),
    ]];

    it.each([
      ['connected parts', { pieces: 'connected' }, 4, [0, 1, 0, 10, 11, 10, 20, 21, 20, 1000]],
      ['primitives', { pieces: 'primitive' }, 3, [0, 1, 0, 10, 11, 10, 20, 21, 20]],
      ['attribute values', { pieces: 'attribute', attributeName: 'name' }, 2, [0, 1, 0, 20, 21, 20, 10, 11, 10]],
    ])('runs once per piece: %s', async (_, props, pieces, points) => {
      const graph = await open(...each(props));
      expect(unsettled(graph)).toEqual([]);
      expect(calls).toBe(pieces);
      const studio = outputs(graph);
      expect(studio).toEqual(await headless(...each(props), studio));
      expect(xs(studio.each.geometry)).toEqual(points);
      // The contents show the last piece.
      expect([studio.piece.index, studio.piece.count]).toEqual([pieces - 1, pieces]);
    });

    it('drops a piece with no result', async () => {
      work = (piece, index) => index === 1 ? null : piece;
      const result = await both(...each());
      expect(result.studio).toEqual(result.runtime);
      expect(xs(result.studio.each.geometry)).toEqual([0, 1, 0, 20, 21, 20, 1000]);
    });

    it('gives empty geometry and clears its contents when no piece comes in', async () => {
      const graph = await open(...each());
      expect(output(graph, 'body', 'result')).toBeDefined();
      given = triangles([]);
      calls = 0;
      graph.getNode('given')!.markDirty();
      await cook(graph);
      await idle(graph);
      expect(unsettled(graph)).toEqual([]);
      expect(calls).toBe(0);
      const studio = outputs(graph);
      expect(studio).toEqual(await headless(...each(), studio));
      expect(studio.each.geometry).toMatchObject({ pointCount: 0, detail: given.detail });
      expect([studio.body.result, studio.piece.index]).toEqual([undefined, undefined]);
    });

    it('runs inside a Feedback', async () => {
      const result = await both([
        { id: 'given', module: 'cascade.eachtest.Given' },
        loop({ steps: 3 }),
        within('previous', 'cascade.core.Previous'),
        within('each', 'cascade.geo.ForEach'),
        inside('each', 'piece', 'cascade.geo.Piece'),
        inside('each', 'move', 'cascade.geo.Transform', move),
        inside('each', 'eachOut', 'cascade.core.Output', { props: { outputIndex: 0 } }),
        within('out', 'cascade.core.Output', { props: { outputIndex: 0 } }),
      ], [
        wire('given', 'geometry', 'loop', 'initial'),
        wire('previous', 'value', 'each', 'geometry'),
        wire('piece', 'geometry', 'move', 'geometry'),
        wire('move', 'geometry', 'eachOut', 'input'),
        wire('each', 'geometry', 'out', 'input'),
      ]);
      expect(result.studio).toEqual(result.runtime);
      expect(xs(result.studio.loop.result)).toEqual([3, 4, 3, 13, 14, 13, 23, 24, 23, 1003]);
    });

    it('runs a Feedback inside it, from each piece\'s own start', async () => {
      const result = await both([
        { id: 'given', module: 'cascade.eachtest.Given' },
        { id: 'each', module: 'cascade.geo.ForEach' },
        inside('each', 'piece', 'cascade.geo.Piece'),
        inside('each', 'loop', 'cascade.core.Feedback'),
        within('previous', 'cascade.core.Previous'),
        within('move', 'cascade.geo.Transform', move),
        within('loopOut', 'cascade.core.Output', { props: { outputIndex: 0 } }),
        inside('each', 'out', 'cascade.core.Output', { props: { outputIndex: 0 } }),
      ], [
        wire('given', 'geometry', 'each', 'geometry'),
        wire('piece', 'geometry', 'loop', 'initial'),
        // Piece 0 takes no steps, piece 1 takes one, and so on.
        [['piece', 1, 'index'], ['loop', 1, 'steps']],
        wire('previous', 'value', 'move', 'geometry'),
        wire('move', 'geometry', 'loopOut', 'input'),
        wire('loop', 'result', 'out', 'input'),
      ]);
      expect(result.studio).toEqual(result.runtime);
      expect(xs(result.studio.each.geometry)).toEqual([0, 1, 0, 11, 12, 11, 22, 23, 22, 1003]);
    });

    it('refuses a wire out of it in the CLI\'s words, and keeps what was there', async () => {
      const [nodes, wires] = each();
      const graph = await open([
        ...nodes,
        inside('each', 'loop', 'cascade.core.Feedback'),
        within('deep', 'cascade.geo.Transform'),
        inside('each', 'beside', 'cascade.geo.Transform'),
        { id: 'after', module: 'cascade.geo.Transform' },
      ], [...wires, wire('each', 'geometry', 'after', 'geometry')]);
      const connect = (from: string, to: string) => {
        const input = graph.getNode(to)!.inputs.find(port => port.name === 'geometry')!;
        graph.connect(graph.getNode(from)!.outputs.find(port => port.name === 'geometry')!, input);
        return input.connections.map(({ from: source }) => source.nodeId);
      };
      const refusal = (id: string) => `Invalid connection: ${id}.geometry is inside each, which runs once per piece, so nothing outside can read it directly. Wire it to out.input and read each.geometry`;
      expect(() => connect('piece', 'after')).toThrow(refusal('piece'));
      expect(() => connect('deep', 'after')).toThrow(refusal('deep'));
      expect(() => connect('piece', 'each')).toThrow(refusal('piece'));
      expect(graph.getNode('after')!.inputs[0].connections.map(({ from }) => from.nodeId)).toEqual(['each']);
      // Out of the Feedback, but still inside the For Each; and into it from outside.
      expect(connect('deep', 'beside')).toEqual(['deep']);
      expect(connect('given', 'deep')).toEqual(['given']);
    });

    it('shows a failure on the node that failed, with its piece, and recovers', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      work = (piece, index) => { if (index === 2) throw new Error('no twos'); return piece; };
      const graph = await open(...each());
      const cooks = cooksOf(graph, 'each');
      await idle(graph);
      expect(cooks.count).toBe(0);
      expect(graph.getNode('body')!.error?.message).toBe('failed on piece 2: no twos');
      expect(graph.getNode('each')!.error?.message).toBe('body: failed on piece 2: no twos');
      expect(graph.getNode('piece')!.error).toBeNull();
      work = piece => piece;
      graph.getNode('body')!.markDirty();
      await cook(graph);
      expect(unsettled(graph)).toEqual([]);
      expect(xs(output(graph, 'each', 'geometry'))).toHaveLength(10);
    });

    describe('a loop block wired on the canvas', () => {
      /** Given -> Loop -> Loop Piece -> move -> body -> Loop End; `rest` adds to a node by id. */
      const block = (props: object = {}, passes = 1, rest: Record<string, object> = {}): [Entry[], Wire[]] => [[
        { id: 'given', module: 'cascade.eachtest.Given' },
        { id: 'start', module: 'cascade.geo.Loop' },
        { id: 'piece', module: 'cascade.geo.LoopPiece' },
        { id: 'move', module: 'cascade.geo.Transform', ...move },
        { id: 'body', module: 'cascade.eachtest.Body' },
        { id: 'end', module: 'cascade.geo.LoopEnd', props, inputs: { passes } },
        { id: 'after', module: 'cascade.geo.Transform', inputs: { translate: [0, 5, 0] } },
      ].map(node => ({ ...node, ...rest[node.id] })) as Entry[], [
        wire('given', 'geometry', 'start', 'geometry'),
        wire('start', 'loop', 'piece', 'loop'),
        wire('start', 'loop', 'end', 'loop', 1),
        wire('piece', 'geometry', 'move', 'geometry'),
        wire('move', 'geometry', 'body', 'piece'),
        [['piece', 1, 'index'], ['body', 1, 'index']],
        wire('body', 'result', 'end', 'geometry'),
        wire('end', 'geometry', 'after', 'geometry'),
      ]];

      it.each([
        ['Pieces', { mode: 'pieces', pieces: 'primitive' }, 1, 3, 2, [1, 2, 1, 11, 12, 11, 21, 22, 21]],
        ['Feedback', { mode: 'feedback' }, 4, 4, 3, [4, 5, 4, 14, 15, 14, 24, 25, 24, 1004]],
      ])('gives what the runtime gives: %s', async (_, props, passes, runs, last, points) => {
        const graph = await open(...block(props, passes));
        expect(unsettled(graph)).toEqual([]);
        const cooks = cooksOf(graph, 'end');
        await idle(graph);
        expect(cooks.count).toBe(0);
        expect(calls).toBe(runs);
        const studio = outputs(graph);
        expect(studio).toEqual(await headless(...block(props, passes), studio));
        expect(xs(studio.end.geometry)).toEqual(points);
        // The body shows its last piece or pass.
        expect([studio.piece.index, studio.piece.count]).toEqual([last, runs]);
        expect(studio.body.result).toEqual(studio.move.geometry);
      });

      it('cooks the block again for an edit inside it and for a value from outside', async () => {
        const [nodes, wires] = block({ mode: 'feedback' }, 2);
        nodes.push({ id: 'shift', module: 'cascade.eachtest.Shift' });
        let shift = [2, 0, 0];
        module('cascade.eachtest.Shift', { outputs: { value: { kind: 'data', type: 'vec3' } } }, ({ outputs }) => outputs.value.set(shift));
        registerDefinitionNodes([testModules.get('cascade.eachtest.Shift')!]);
        const translate = (await open(nodes, [])).getNode('move')!.inputs.findIndex(port => port.name === 'translate');
        wires.push(wire('shift', 'value', 'move', 'translate', translate));

        const graph = await open(nodes, wires);
        expect(unsettled(graph)).toEqual([]);
        expect(xs(output(graph, 'after', 'geometry'))[0]).toBe(4);
        shift = [3, 0, 0];
        graph.getNode('shift')!.markDirty();
        await cook(graph);
        expect(xs(output(graph, 'after', 'geometry'))[0]).toBe(6);

        const cooks = cooksOf(graph, 'end');
        edit(graph, 'end', 'passes', 3);
        await cook(graph);
        expect(xs(output(graph, 'after', 'geometry'))[0]).toBe(9);
        work = () => triangles(['only']);
        graph.getNode('body')!.markDirty();
        await cook(graph);
        await idle(graph);
        expect(cooks.count).toBe(2);
        expect(xs(output(graph, 'after', 'geometry'))).toEqual([0, 1, 0]);
        expect(unsettled(graph)).toEqual([]);
      });

      it('shows a failure on the body node, and recovers', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        work = (piece, index) => { if (index === 2) throw new Error('no twos'); return piece; };
        const graph = await open(...block({ mode: 'pieces', pieces: 'primitive' }));
        const cooks = cooksOf(graph, 'end');
        await idle(graph);
        expect(cooks.count).toBe(0);
        expect(graph.getNode('body')!.error?.message).toBe('failed on piece 2: no twos');
        expect(graph.getNode('end')!.error?.message).toBe('body: failed on piece 2: no twos');
        expect([graph.getNode('piece')!.error, graph.getNode('move')!.error]).toEqual([null, null]);
        work = piece => piece;
        graph.getNode('body')!.markDirty();
        await cook(graph);
        expect(unsettled(graph)).toEqual([]);
        expect(xs(output(graph, 'end', 'geometry'))).toHaveLength(9);
      });

      it.each(['start', 'piece'])('runs the same with %s bypassed, as in the runtime', async id => {
        const props = { mode: 'pieces', pieces: 'primitive' };
        const doc = block(props, 1, { [id]: { bypass: true } });
        const graph = await open(...doc);
        expect(graph.getNode(id)!.bypass).toBe(true);
        expect(unsettled(graph)).toEqual([]);
        const studio = outputs(graph);
        expect(studio).toEqual(await headless(...doc, studio));
        expect(xs(studio.end.geometry)).toEqual([1, 2, 1, 11, 12, 11, 21, 22, 21]);
      });

      it('passes the Loop\'s geometry on with the Loop End bypassed, as in the runtime, and back', async () => {
        const doc = block({ mode: 'feedback' }, 2);
        const graph = await open(...doc);
        const looped = output(graph, 'end', 'geometry');
        graph.getNode('end')!.setBypass(true);
        await cook(graph);
        expect(unsettled(graph)).toEqual([]);
        expect(output(graph, 'end', 'geometry')).toEqual(given);
        const off = await headless(...block({ mode: 'feedback' }, 2, { end: { bypass: true } }), { end: { geometry: 0 }, after: { geometry: 0 } });
        expect(off.end.geometry).toEqual(given);
        expect(output(graph, 'after', 'geometry')).toEqual(off.after.geometry);
        graph.getNode('end')!.setBypass(false);
        await cook(graph);
        expect(output(graph, 'end', 'geometry')).toEqual(looped);
      });

      it('runs a block inside a block, and passes through the inner one when it is bypassed', async () => {
        const nested = (bypass: boolean): [Entry[], Wire[]] => {
          const [nodes, wires] = block({ mode: 'pieces', pieces: 'primitive' });
          return [[...nodes,
            { id: 'innerStart', module: 'cascade.geo.Loop' },
            { id: 'innerPiece', module: 'cascade.geo.LoopPiece' },
            { id: 'innerMove', module: 'cascade.geo.Transform', ...move },
            { id: 'innerEnd', module: 'cascade.geo.LoopEnd', props: { mode: 'feedback' }, inputs: { passes: 3 }, ...(bypass ? { bypass } : {}) } as Entry,
          ], [...wires.filter(([, to]) => to[0] !== 'end' || to[2] !== 'geometry'),
            wire('body', 'result', 'innerStart', 'geometry'),
            wire('innerStart', 'loop', 'innerPiece', 'loop'),
            wire('innerStart', 'loop', 'innerEnd', 'loop', 1),
            wire('innerPiece', 'geometry', 'innerMove', 'geometry'),
            wire('innerMove', 'geometry', 'innerEnd', 'geometry'),
            wire('innerEnd', 'geometry', 'end', 'geometry'),
          ]];
        };
        for (const bypass of [false, true]) {
          const graph = await open(...nested(bypass));
          expect(unsettled(graph)).toEqual([]);
          const studio = outputs(graph);
          expect(studio).toEqual(await headless(...nested(bypass), studio));
          expect(xs(studio.end.geometry)[0]).toBe(bypass ? 1 : 4);
        }
      });
    });
  });

  describe('failing and stopping', () => {
    /** A body whose work the test decides, one call per step. */
    let work: (value: number, signal: AbortSignal) => unknown = value => value + 1;
    const probe = {
      kind: 'definition-v1', moduleId: 'cascade.looptest.Probe',
      definition: {
        apiVersion: 1, runsOn: 'portable',
        inputs: { value: { kind: 'data', type: 'float', default: 0 } },
        outputs: { value: { kind: 'data', type: 'float' } },
      },
      loadExecute: async () => async ({ inputs, outputs, signal }: { inputs: { value: number }; outputs: { value: { set(value: unknown): void } }; signal: AbortSignal }) => {
        outputs.value.set(await work(inputs.value, signal));
      },
    } as unknown as DefinitionNodeRegistration;
    beforeAll(() => { registerDefinitionNodes([probe]); });
    beforeEach(() => { work = value => value + 1; });
    afterEach(() => { vi.restoreAllMocks(); });

    const probed = (): [Entry[], Wire[]] => [[
      loop({ initial: 1, steps: 3 }, { history: 3 }),
      within('previous', 'cascade.core.Previous'),
      within('body', 'cascade.looptest.Probe'),
      within('out', 'cascade.core.Output', { props: { outputIndex: 0 } }),
    ], [wire('previous', 'value', 'body', 'value'), wire('body', 'value', 'out', 'input')]];
    const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {});

    it('shows a failure on the node that failed, once, and recovers', async () => {
      const logged = quiet();
      const graph = await open(...probed());
      expect(output(graph, 'loop', 'result')).toBe(4);
      const cooks = cooksOf(graph, 'loop');
      work = value => { if (value === 2) throw new Error('no twos'); return value + 1; };
      graph.getNode('body')!.markDirty();
      await idle(graph);
      // What the Viewer asks before it polls for another cook.
      expect(graph.nodes.filter(node => node.isDirty && !node.hasSettledFailure)).toEqual([]);
      expect(cooks.count).toBe(1);
      expect(logged).toHaveBeenCalledTimes(1);
      expect(graph.getNode('body')!.error?.message).toBe('failed on step 1: no twos');
      // Only the box and the node at fault turn red, not the rest of the contents.
      expect(graph.nodes.filter(node => node.cookState === 'error').map(node => node.id).sort()).toEqual(['body', 'loop']);
      expect(graph.getNode('loop')!.error?.message).toBe('body: failed on step 1: no twos');
      expect(graph.getNode('previous')!.error).toBeNull();
      expect(output(graph, 'loop', 'result')).toBe(4);
      work = value => value + 2;
      graph.getNode('body')!.markDirty();
      await cook(graph);
      expect(unsettled(graph)).toEqual([]);
      expect(output(graph, 'loop', 'result')).toBe(7);
    });

    it('publishes nothing from a cook that was superseded part way', async () => {
      const graph = await open(...probed());
      const before = outputs(graph);
      const seen: unknown[] = [];
      let entered = () => {};
      const reached = new Promise<void>(resolve => { entered = resolve; });
      let release = () => {};
      const held = new Promise<void>(resolve => { release = resolve; });
      let first = true;
      work = async (value, signal) => {
        if (first && value === 2) {
          first = false;
          entered();
          await held;
          seen.push(signal.aborted, outputs(graph));
          return 100;
        }
        return value + 10;
      };
      edit(graph, 'loop', 'initial', 2);
      const running = cook(graph);
      await reached;
      edit(graph, 'loop', 'initial', 5);
      release();
      await running;
      await cook(graph);
      expect(seen).toEqual([true, before]);
      expect(unsettled(graph)).toEqual([]);
      expect(output(graph, 'loop', 'result')).toBe(35);
      expect(output(graph, 'loop', 'history')).toEqual([15, 25, 35]);
    });

    it('limits each inner node, not the box around them', async () => {
      const graph = await open(...probed());
      graph.getNode('body')!.executionTimeout = 60;
      const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
      work = async value => { await pause(30); return value + 1; };
      edit(graph, 'loop', 'steps', 6);
      await cook(graph);
      expect(unsettled(graph)).toEqual([]);
      expect(output(graph, 'loop', 'result')).toBe(7);

      quiet();
      const cooks = cooksOf(graph, 'loop');
      work = () => new Promise(() => {});
      graph.getNode('body')!.markDirty();
      await pause(80);
      await idle(graph);
      // What the Viewer asks before it polls for another cook.
      expect(graph.nodes.filter(node => node.isDirty && !node.hasSettledFailure)).toEqual([]);
      expect(cooks.count).toBe(1);
      expect(graph.getNode('body')!.error?.message).toBe('Node execution timeout after 60ms');
      expect(graph.getNode('loop')!.error?.message).toContain('body');
      expect(output(graph, 'loop', 'result')).toBe(7);
    });
  });

  describe('what Studio gives each node', () => {
    type Context = { inputs: Record<string, any>; props: Record<string, any>; capabilities: Record<string, any>; outputs: Record<string, { set(value: unknown): void }> };
    const float = { kind: 'data', type: 'float' };
    const node = (name: string, definition: object, run: (context: Context) => void) => ({
      kind: 'definition-v1', moduleId: `cascade.${name}`,
      definition: { apiVersion: 1, runsOn: 'portable', inputs: { value: { ...float, default: 0 } }, outputs: { value: float }, ...definition },
      loadExecute: async () => run,
    }) as unknown as DefinitionNodeRegistration;
    const adds = (context: Context) => context.outputs.value.set(context.inputs.value + context.capabilities.assets.step);
    beforeAll(() => {
      registerDefinitionNodes([node('loopone.Add', { capabilities: ['assets'] }, adds)], { assets: { step: 1 } } as never);
      registerDefinitionNodes([node('looptwo.Add', { capabilities: ['assets'], runsOn: 'server' }, adds)], { assets: { step: 10 } } as never);
      registerDefinitionNodes([
        node('loopnone.Add', { capabilities: ['assets'], runsOn: 'server' }, adds),
        node('loopnone.Pack', { outputs: { info: { kind: 'data', type: 'bundle' } } }, ({ inputs, outputs }) => outputs.info.set({ amount: inputs.value })),
        node('loopnone.Gain', {
          inputs: { info: { kind: 'data', type: 'bundle' } },
          props: { gain: { type: 'float', default: 1 } },
        }, ({ props, outputs }) => outputs.value.set(props.gain)),
      ]);
    });
    afterEach(() => { vi.restoreAllMocks(); });

    const chain = (first: string, second: string): [Entry[], Wire[]] => [[
      loop({ initial: 0, steps: 2 }),
      within('previous', 'cascade.core.Previous'),
      within('one', first), within('two', second),
      within('out', 'cascade.core.Output', { props: { outputIndex: 0 } }),
    ], [wire('previous', 'value', 'one', 'value'), wire('one', 'value', 'two', 'value'), wire('two', 'value', 'out', 'input')]];

    it('gives each node its own library\'s capabilities, server-only nodes too', async () => {
      const graph = await open(...chain('cascade.loopone.Add', 'cascade.looptwo.Add'));
      expect(unsettled(graph)).toEqual([]);
      expect(output(graph, 'loop', 'result')).toBe(22);
    });

    it('says which node lacks a capability', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const graph = await open(...chain('cascade.loopone.Add', 'cascade.loopnone.Add'));
      expect(graph.getNode('two')!.error?.message).toContain('Missing capability assets');
      expect(graph.getNode('one')!.error).toBeNull();
    });

    it('waits for a project module that is still loading', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const graph = await open(...chain('cascade.loopone.Add', 'cascade.loopone.Add'));
      const registration = node('loopone.Late', { capabilities: ['assets'] }, adds);
      const arrive = (id: string, module: Promise<unknown>) => {
        const late = graph.getNode(id)!;
        late.setFunction(moduleNodeFunction(late, 'project.late', module as never, { assets: { step: 5 } } as never));
        return late;
      };
      const later = new Promise(resolve => setTimeout(resolve, 60)).then(() => ({ definition: registration.definition, execute: adds, default: adds }));
      const late = arrive('one', later);
      await cook(graph);
      expect(late.moduleLoading).toBeNull();
      expect(unsettled(graph)).toEqual([]);
      expect(output(graph, 'loop', 'result')).toBe(12);
    });

    it('works out an expression on a wired bundle at every step', async () => {
      const graph = await open([
        loop({ initial: 1, steps: 3 }, { history: 3 }),
        within('previous', 'cascade.core.Previous'),
        within('pack', 'cascade.loopnone.Pack'),
        within('gain', 'cascade.loopnone.Gain', { props: { gain: { value: 1, expression: 'ch("info.amount") * 2' } } }),
        within('out', 'cascade.core.Output', { props: { outputIndex: 0 } }),
      ], [wire('previous', 'value', 'pack', 'value'), wire('pack', 'info', 'gain', 'info'), wire('gain', 'value', 'out', 'input')]);
      expect(unsettled(graph)).toEqual([]);
      expect(output(graph, 'loop', 'history')).toEqual([2, 4, 8]);
    });
  });
});

it('cooks both loops from the document `cascade export --studio` ships', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-studio-loop-'));
  try {
    const write = (name: string, text: string) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); };
    write('package.json', '{"name":"loops","type":"module"}');
    write('studio/index.html', '<html><head></head></html>');
    write('studio/assets/app.js', '');
    write('g.cascade', JSON.stringify({
      version: '0.2',
      nodes: [
        { id: 'grid', module: 'cascade.geo.Grid' },
        { id: 'each', module: 'cascade.geo.ForEach', props: { pieces: 'primitive' } },
        { id: 'piece', module: 'cascade.geo.Piece', parent: 'each' },
        { id: 'loop', module: 'cascade.core.Feedback', parent: 'each', inputs: { steps: 2 } },
        within('previous', 'cascade.core.Previous'),
        within('move', 'cascade.geo.Transform', { inputs: { translate: [1, 0, 0] } }),
        within('step', 'cascade.core.Output', { props: { outputIndex: 0 } }),
        { id: 'out', module: 'cascade.core.Output', parent: 'each', props: { outputIndex: 0 } },
      ],
      connections: [
        wire('grid', 'geometry', 'each', 'geometry'), wire('piece', 'geometry', 'loop', 'initial'),
        wire('previous', 'value', 'move', 'geometry'), wire('move', 'geometry', 'step', 'input'), wire('loop', 'result', 'out', 'input'),
      ],
      editor: { id: 'loops', outputs: [{ id: 'geo', node: 'each', port: 'geometry', format: 'json', view: true }] },
    }));
    const { manifest } = await exportStudio(path.join(root, 'g.cascade'), path.join(root, 'site'), path.join(root, 'studio'));
    const shipped = manifest.graph.document as { nodes: Entry[]; connections: Wire[] };
    const graph = await open(shipped.nodes, shipped.connections);
    expect(unsettled(graph)).toEqual([]);
    // 81 faces of 4 corners, each moved 1 along x in both steps; the grid itself is centred.
    const x = [...(output(graph, 'each', 'geometry') as Geometry).point.P.data].filter((_, i) => i % 3 === 0);
    expect(x).toHaveLength(324);
    expect(x.reduce((sum, value) => sum + value, 0)).toBeCloseTo(648);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
