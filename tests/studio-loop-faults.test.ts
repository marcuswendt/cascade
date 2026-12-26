/** A loop block that is not wired up yet, or wired wrong, in Studio: what it says, on which node, and what still cooks. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { Graph } from '@/nodes/Graph';
import { registerDefinitionNodes } from '@/nodes/definition/DefinitionNode';
import { GeometryBuilder, readAttribute } from '../packages/runtime/src/index.js';
import type { Geometry } from '../packages/contracts/src/index.js';
import type { DefinitionNodeRegistration } from '../packages/runtime/src/types.js';
import { both, cook, cooksOf, headless, idle, open, output, outputs, testModules, unsettled, useStudioLibraries, wire, type Entry, type Wire } from './studioLoopGraphs.js';

useStudioLibraries();

describe('a half-wired loop block in Studio', () => {
  let logged: ReturnType<typeof vi.spyOn>;
  beforeAll(() => {
    testModules.set('cascade.faulttest.Given', {
      kind: 'definition-v1', moduleId: 'cascade.faulttest.Given', loadExecute: async () => ({ outputs }: any) => {
        const builder = new GeometryBuilder({ positionSize: 3 });
        for (const [x, y] of [[0, 0], [1, 0], [0, 1]]) builder.addPoint(x, y, 0);
        builder.addPrimitive([0, 1, 2], { closed: true });
        outputs.geometry.set(builder.build());
      },
      definition: { apiVersion: 1, runsOn: 'portable', outputs: { geometry: { kind: 'data', type: 'geometry' } } },
    } as unknown as DefinitionNodeRegistration);
    registerDefinitionNodes([...testModules.values()]);
  });
  beforeEach(() => { logged = vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  const move = (id: string): Entry => ({ id, module: 'cascade.geo.Transform', inputs: { translate: [1, 0, 0] } }) as Entry;
  const geometry = (from: string, to: string): Wire => wire(from, 'geometry', to, 'geometry');
  /** `fed` -> Loop -> Loop Piece -> move -> Loop End, three passes; each id starts with `name`. */
  const block = (name: string, fed: string): [Entry[], Wire[]] => [[
    { id: `${name}L`, module: 'cascade.geo.Loop' },
    { id: `${name}P`, module: 'cascade.geo.LoopPiece' },
    move(`${name}M`),
    { id: `${name}E`, module: 'cascade.geo.LoopEnd', props: { mode: 'feedback' }, inputs: { passes: 3 } } as Entry,
  ], [
    geometry(fed, `${name}L`),
    wire(`${name}L`, 'loop', `${name}P`, 'loop'),
    wire(`${name}L`, 'loop', `${name}E`, 'loop', 1),
    geometry(`${name}P`, `${name}M`),
    geometry(`${name}M`, `${name}E`),
  ]];
  /** Those parts, with a node that has nothing to do with them. */
  const graphOf = (...parts: [Entry[], Wire[]][]): [Entry[], Wire[]] => [
    [{ id: 'given', module: 'cascade.faulttest.Given' }, move('apart'), ...parts.flatMap(([nodes]) => nodes)],
    [geometry('given', 'apart'), ...parts.flatMap(([, wires]) => wires)],
  ];
  const without = ([nodes, wires]: [Entry[], Wire[]], from: string, to: string): [Entry[], Wire[]] =>
    [nodes, wires.filter(([source, target]) => source[0] !== from || target[0] !== to)];
  const x = (graph: Graph, id: string) => (readAttribute((output(graph, id, 'geometry') as Geometry).point.P, 0) as number[])[0];
  const connect = (graph: Graph, from: string, to: string, name = 'geometry') =>
    graph.connect(graph.getNode(from)!.outputs[0], graph.getNode(to)!.inputs.find(port => port.name === name)!);
  const disconnect = (graph: Graph, from: string, to: string) =>
    graph.disconnect(graph.connections.find(each => each.from.nodeId === from && each.to.nodeId === to)!.id);
  const errors = (graph: Graph) => Object.fromEntries(graph.nodes.filter(node => node.error).map(node => [node.id, node.error!.message]));

  const leaving = (): [Entry[], Wire[]] => graphOf(block('a', 'given'), [
    [{ id: 'mix', module: 'cascade.geo.Merge' }], []]);

  const unpaired = (id: string) => `Loop End ${id} has no Loop wired into its loop input, so it does not know which block it ends.`;
  const endless = (id: string) => `Loop ${id} has no Loop End wired to it, so its block never finishes.`;
  /** One node reading both blocks. With `fed`, it is also what each block ends on. */
  const shared = (fed: boolean): [Entry[], Wire[]] => {
    const [nodes, wires] = graphOf(block('a', 'given'), block('b', 'given'));
    return [[...nodes, { id: 'mix', module: 'cascade.geo.Merge' }], [
      ...wires.filter(([from]) => !fed || !['aM', 'bM'].includes(from[0])),
      wire('aM', 'geometry', 'mix', 'input_0'), wire('bM', 'geometry', 'mix', 'input_1', 1),
      ...(fed ? [geometry('mix', 'aE'), geometry('mix', 'bE')] : []),
    ]];
  };

  const cases: [string, () => [Entry[], Wire[]], Record<string, string>][] = [
    ['a lone Loop', () => graphOf([[{ id: 'aL', module: 'cascade.geo.Loop' }], [geometry('given', 'aL')]]), { aL: endless('aL') }],
    ['a lone Loop End', () => graphOf([[{ id: 'aE', module: 'cascade.geo.LoopEnd' }], [geometry('given', 'aE')]]), { aE: unpaired('aE') }],
    ['a Loop End not wired back', () => without(graphOf(block('a', 'given')), 'aL', 'aE'), { aL: endless('aL'), aE: unpaired('aE') }],
    ['two Loop Ends', () => graphOf(block('a', 'given'), [[{ id: 'aE2', module: 'cascade.geo.LoopEnd' }], [wire('aL', 'loop', 'aE2', 'loop', 1), geometry('aM', 'aE2')]]),
      { aE: 'Loop aL has two Loop Ends, aE and aE2. A block has one.', aE2: 'Loop aL has two Loop Ends, aE and aE2. A block has one.' }],
  ];
  it.each(cases)('says what is wrong on the node: %s', async (_, make, expected) => {
    const graph = await open(...make());
    expect(errors(graph)).toEqual(expected);
    expect(x(graph, 'apart')).toBe(1);
    expect(graph.getNode('apart')!.cookState).toBe('clean');
    // The runtime refuses the same graph in the same words.
    await expect(headless(...make(), {})).rejects.toThrow(/Loop/);
    logged.mockClear();
    await idle(graph);
    expect(logged).not.toHaveBeenCalled();
  });

  it('runs a Loop Piece with no Loop as piece 0 of 1, as the runtime does', async () => {
    const result = await both(...graphOf([[{ id: 'aP', module: 'cascade.geo.LoopPiece' }, move('aM')], [wire('given', 'geometry', 'aP', 'loop'), geometry('aP', 'aM')]]));
    expect(result.studio).toEqual(result.runtime);
    expect([result.studio.aP.index, result.studio.aP.count]).toEqual([0, 1]);
  });

  it('says on both Loop Ends that two blocks overlap', async () => {
    const graph = await open(...shared(false));
    const overlap = 'Blocks aE and bE overlap without one inside the other, so mix cannot belong to either.';
    expect(errors(graph)).toEqual({ aE: overlap, bE: overlap });
    expect(x(graph, 'apart')).toBe(1);
    await expect(headless(...shared(false), {})).rejects.toThrow(overlap);
    graph.removeElement('mix');
    await cook(graph);
    expect(unsettled(graph)).toEqual([]);
    expect([x(graph, 'aE'), x(graph, 'bE')]).toEqual([3, 3]);
  });

  it('says on each Loop End which other one its block runs into', async () => {
    const graph = await open(...shared(true));
    const crossed = (end: string, other: string) => `A wire leaves block ${end} into the Loop End ${other}, whose Loop is outside the block.`;
    expect(errors(graph)).toEqual({ aE: crossed('aE', 'bE'), bE: crossed('bE', 'aE') });
    expect(x(graph, 'apart')).toBe(1);
  });

  it('names the node a wire leaves the block through', async () => {
    const [nodes, wires] = leaving();
    const doc: [Entry[], Wire[]] = [nodes, [...wires, wire('aM', 'geometry', 'mix', 'input_0'), wire('aE', 'geometry', 'mix', 'input_1', 1)]];
    const graph = await open(...doc);
    expect(errors(graph)).toEqual({ aE: expect.stringMatching(/^mix reads both the inside of block aE and its result/) });
    await expect(headless(...doc, {})).rejects.toThrow('mix reads both the inside of block aE');
    disconnect(graph, 'aM', 'mix');
    await cook(graph);
    expect(errors(graph)).toEqual({});
    expect(x(graph, 'aE')).toBe(3);
  });

  it('clears as the block is wired up one wire at a time', async () => {
    const [nodes, wires] = graphOf(block('a', 'given'));
    const graph = await open(nodes, []);
    expect(errors(graph)).toEqual({ aL: endless('aL'), aE: unpaired('aE') });
    for (const [from, to] of wires) { connect(graph, from[0], to[0], to[2]); await cook(graph); }
    expect(unsettled(graph)).toEqual([]);
    expect(x(graph, 'aE')).toBe(3);
    const cooks = cooksOf(graph, 'aE');
    await idle(graph);
    expect(cooks.count).toBe(0);
    disconnect(graph, 'aL', 'aE');
    await cook(graph);
    expect(errors(graph)).toEqual({ aL: endless('aL'), aE: unpaired('aE') });
    connect(graph, 'aL', 'aE', 'loop');
    await cook(graph);
    expect(unsettled(graph)).toEqual([]);
    expect(x(graph, 'aE')).toBe(3);
  });

  it('shows a faulty block inside a good one on its own node, and the good one leads to it', async () => {
    const [nodes, wires] = graphOf(block('a', 'given'), block('b', 'aM'));
    const nested: [Entry[], Wire[]] = [nodes, [...wires.filter(([from, to]) => from[0] !== 'aM' || to[0] !== 'aE'), geometry('bE', 'aE')]];
    const graph = await open(...without(nested, 'bL', 'bE'));
    expect(errors(graph)).toEqual({ aE: `bL: ${endless('bL')}`, bL: endless('bL') });
    expect(x(graph, 'apart')).toBe(1);
    logged.mockClear();
    await idle(graph);
    expect(logged).not.toHaveBeenCalled();
    connect(graph, 'bL', 'bE', 'loop');
    await cook(graph);
    expect(unsettled(graph)).toEqual([]);
    expect(x(graph, 'aE')).toBe(12);
    const studio = outputs(graph);
    expect(studio).toEqual(await headless(...nested, studio));
  });

  it('shows a faulty block inside a Feedback box on its own node, and the box leads to it', async () => {
    const boxed = (nodes: Entry[]) => nodes.map(node => ({ ...node, parent: 'box' }));
    const [nodes, wires] = block('a', 'previous');
    const doc = graphOf([[
      { id: 'box', module: 'cascade.core.Feedback', inputs: { steps: 2 } } as Entry,
      ...boxed([{ id: 'previous', module: 'cascade.core.Previous' }, ...nodes, { id: 'out', module: 'cascade.core.Output', props: { outputIndex: 0 } } as Entry]),
    ], [
      wire('given', 'geometry', 'box', 'initial'), wire('previous', 'value', 'aL', 'geometry'),
      ...wires.slice(1), wire('aE', 'geometry', 'out', 'input'),
    ]]);
    const graph = await open(...without(doc, 'aL', 'aE'));
    // The first one found in the box speaks for it.
    expect(errors(graph)).toEqual({ aL: endless('aL'), box: `aL: ${endless('aL')}` });
    expect(x(graph, 'apart')).toBe(1);
    connect(graph, 'aL', 'aE', 'loop');
    await cook(graph);
    expect(unsettled(graph)).toEqual([]);
    const studio = outputs(graph);
    expect(studio).toEqual(await headless(...doc, studio));
  });

  it.each([
    ['aL', { aE: unpaired('aE') }],
    ['aE', { aL: endless('aL') }],
    ['aP', {}],
    // The block is whole with nothing to carry, which the runtime says when it runs.
    ['aM', { aE: expect.stringMatching(/^aE has nothing wired into its geometry input/) }],
  ])('keeps going with %s deleted from a working block', async (id, expected) => {
    const doc = graphOf(block('a', 'given'), [[move('after')], [geometry('aE', 'after')]]);
    const graph = await open(...doc);
    expect(x(graph, 'after')).toBe(4);
    graph.removeElement(id);
    await cook(graph);
    await idle(graph);
    const rest: [Entry[], Wire[]] = [doc[0].filter(node => node.id !== id), doc[1].filter(([from, to]) => from[0] !== id && to[0] !== id)];
    const found = errors(graph);
    if (Object.keys(expected).length) expect(found).toEqual(expected);
    else {
      // Still a block: every pass ends on what is left of its body.
      expect(unsettled(graph)).toEqual([]);
      const studio = outputs(graph);
      expect(studio).toEqual(await headless(...rest, studio));
    }
    expect(x(graph, 'apart')).toBe(1);
    expect(x(graph, 'given')).toBe(0);
  });

  it('logs nothing while the wires of an opened graph bind', async () => {
    // Nothing feeds the Loop, so only its unbound Loop End says to wait.
    const [nodes, wires] = without(graphOf(block('a', 'given')), 'given', 'aL');
    const saved = { version: '0.2', nodes: nodes.map(node => ({ source: 'stdlib', position: [0, 0], ...node, inputs: [] })), connections: wires };
    const graph = Graph.fromJSON(structuredClone(saved) as never) as Graph;
    // Cooked before any wire has bound, as the app's first pass can be.
    await graph.execute();
    await graph.scheduler.whenIdle();
    expect(logged).not.toHaveBeenCalled();
    expect(errors(graph)).toEqual({});
    graph.restoreConnections();
    graph.markConnectionsSettled();
    await cook(graph);
    expect(logged).not.toHaveBeenCalled();
    expect(unsettled(graph)).toEqual([]);
  });

  it('says so once the wires have settled and one could not bind', async () => {
    const [nodes, wires] = graphOf(block('a', 'given'));
    const graph = await open(nodes, wires.map(([from, to]) => to[0] === 'aE' && to[2] === 'loop' ? [['gone', 0, 'loop'], to] : [from, to]) as Wire[]);
    expect(errors(graph)).toMatchObject({ aL: endless('aL') });
  });
});
