/** For Each boxes and open-canvas loop blocks give the same values in Studio as in the runtime. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerDefinitionNodes } from '@/nodes/definition/DefinitionNode';
import { GeometryBuilder, readAttribute } from '../packages/runtime/src/index.js';
import type { Geometry } from '../packages/contracts/src/index.js';
import type { DefinitionNodeRegistration } from '../packages/runtime/src/types.js';
import { both, cook, cooksOf, edit, headless, idle, loop, open, output, outputs, testModules, unsettled, useStudioLibraries, wire, within, type Entry, type Wire } from './studioLoopGraphs.js';

useStudioLibraries();

describe('a For Each box in Studio and in the runtime', () => {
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

  describe('loops inside loops, as blocks and boxes, in both modes', () => {
    let log: string[] = [];
    let failing = false;
    type Port = [id: string, name: string, at?: number];
    interface Shape { inside?: string; nodes: Entry[]; wires: Wire[]; feed: Port; piece: Port; index: Port; sink: Port; result: Port }
    const link = ([from, output, at = 0]: Port, [to, input, slot = 0]: Port): Wire => [[from, at, output], [to, slot, input]];
    const put = (parent: string | undefined, id: string, module: string, rest = {}) => ({ id, module, ...(parent ? { parent } : {}), ...rest });

    beforeAll(() => {
      module('cascade.eachtest.Log', { inputs: { geometry: any, a: any, b: any }, outputs: { result: { kind: 'data', type: 'any' } } },
        ({ inputs, outputs }) => {
          log.push(`${inputs.a},${inputs.b}`);
          if (failing && inputs.a === 1 && inputs.b === 1) throw new Error('no ones');
          outputs.result.set(inputs.geometry);
        });
      module('cascade.eachtest.Triple', { inputs: { geometry: any }, outputs: { geometry: { kind: 'data', type: 'geometry' } } },
        ({ outputs }) => { outputs.geometry.set(triangles(['x', 'y', 'z'])); });
      registerDefinitionNodes([...testModules.values()]);
    });

    /** One loop, as a block or a box, in either mode, with one shape for wiring. */
    function loopOf(kind: string, mode: string, id: string, passes: number, parent?: string): Shape {
      const feedback = mode === 'feedback';
      if (kind === 'block') return {
        inside: parent,
        nodes: [
          put(parent, `${id}L`, 'cascade.geo.Loop'),
          put(parent, `${id}P`, 'cascade.geo.LoopPiece'),
          put(parent, `${id}E`, 'cascade.geo.LoopEnd', { props: { mode, pieces: 'primitive' }, inputs: { passes } }),
        ],
        wires: [link([`${id}L`, 'loop'], [`${id}P`, 'loop']), link([`${id}L`, 'loop'], [`${id}E`, 'loop', 1])],
        feed: [`${id}L`, 'geometry'], piece: [`${id}P`, 'geometry'], index: [`${id}P`, 'index', 1], sink: [`${id}E`, 'geometry'], result: [`${id}E`, 'geometry'],
      };
      return {
        inside: id,
        nodes: [
          feedback ? put(parent, id, 'cascade.core.Feedback', { inputs: { steps: passes } })
            : put(parent, id, 'cascade.geo.ForEach', { props: { pieces: 'primitive' } }),
          put(id, `${id}P`, feedback ? 'cascade.core.Previous' : 'cascade.geo.Piece'),
          put(id, `${id}O`, 'cascade.core.Output', { props: { outputIndex: 0 } }),
        ],
        wires: [],
        feed: [id, feedback ? 'initial' : 'geometry'], piece: [`${id}P`, feedback ? 'value' : 'geometry'], index: [`${id}P`, feedback ? 'step' : 'index', 1],
        sink: [`${id}O`, 'input'], result: [id, feedback ? 'result' : 'geometry'],
      };
    }

    /** Two turns of an outer loop, each running three of an inner one whose body reads both indexes. */
    const nested = (outer: Shape, inner: Shape, feedFrom: string): [Entry[], Wire[]] => [[
      { id: 'given', module: 'cascade.eachtest.Given' },
      ...outer.nodes,
      put(feedFrom === 'outer' ? outer.inside : undefined, 'triple', 'cascade.eachtest.Triple'),
      ...inner.nodes,
      put(inner.inside, 'log', 'cascade.eachtest.Log'),
      // Reads the outer piece again, after the inner loop has finished.
      put(outer.inside, 'after', 'cascade.eachtest.Body'),
    ], [
      ...outer.wires,
      ...inner.wires,
      link(['given', 'geometry'], outer.feed),
      ...(feedFrom === 'outer' ? [link(outer.piece, ['triple', 'geometry'])] : []),
      link(['triple', 'geometry'], inner.feed),
      link(inner.piece, ['log', 'geometry']),
      link(outer.index, ['log', 'a', 1]),
      link(inner.index, ['log', 'b', 2]),
      link(['log', 'result'], inner.sink),
      link(inner.result, ['after', 'piece']),
      link(outer.index, ['after', 'index', 1]),
      link(['after', 'result'], outer.sink),
    ]];
    const turns = ['0,0', '0,1', '0,2', '1,0', '1,1', '1,2'];

    /** Studio runs each turn once, stays settled, and ends on the runtime's values. */
    async function same(doc: [Entry[], Wire[]], expected = turns): Promise<ReturnType<typeof outputs>> {
      log = [];
      const graph = await open(...doc);
      await idle(graph);
      expect(unsettled(graph)).toEqual([]);
      expect(log).toEqual(expected);
      const studio = outputs(graph);
      log = [];
      expect(studio).toEqual(await headless(...doc, studio));
      expect(log).toEqual(expected);
      // An edit deep inside runs the whole of it once more.
      log = [];
      graph.getNode('log')!.markDirty();
      await cook(graph);
      await idle(graph);
      expect(unsettled(graph)).toEqual([]);
      expect(log).toEqual(expected);
      expect(outputs(graph)).toEqual(studio);
      return studio;
    }

    const kinds = [['block', 'pieces'], ['block', 'feedback'], ['box', 'pieces'], ['box', 'feedback']];
    const pairs = kinds.flatMap(outer => kinds.flatMap(inner => ['outer', 'outside'].map(feed => [...inner, ...outer, feed])));
    it.each(pairs)('%s (%s) in a %s (%s), fed from %s', async (innerKind, innerMode, outerKind, outerMode, feed) => {
      given = triangles(['a', 'b']);
      const outer = loopOf(outerKind, outerMode, 'outer', 2);
      const inner = loopOf(innerKind, innerMode, 'inner', 3, outer.inside);
      const studio = await same(nested(outer, inner, feed));
      // The inner loop gives three triangles; an outer Pieces loop merges two of those.
      expect((studio[outer.result[0]][outer.result[1]] as Geometry).pointCount).toBe(outerMode === 'pieces' ? 18 : 9);
    });

    it.each(kinds.flatMap(outer => kinds.map(inner => [...inner, ...outer])))('a failure in a %s (%s) in a %s (%s) shows on its node and clears', async (innerKind, innerMode, outerKind, outerMode) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      given = triangles(['a', 'b']);
      const outer = loopOf(outerKind, outerMode, 'outer', 2);
      const inner = loopOf(innerKind, innerMode, 'inner', 3, outer.inside);
      failing = true;
      try {
        const graph = await open(...nested(outer, inner, 'outer'));
        log = [];
        await idle(graph);
        expect(log).toEqual([]);
        expect(graph.getNode('log')!.error?.message).toMatch(/no ones$/);
        // The inner loop only leads to it; the outer one, which cooked, says it too.
        expect(graph.nodes.filter(node => node.cookState === 'error').map(node => node.id).sort()).toEqual(['log', inner.result[0], outer.result[0]].sort());
        expect(graph.nodes.filter(node => node.error).map(node => node.id).sort()).toEqual(['log', outer.result[0]].sort());
        failing = false;
        graph.getNode('log')!.markDirty();
        await cook(graph);
        expect(unsettled(graph)).toEqual([]);
      } finally { failing = false; }
    });

    it('a Loop Piece in a box inside its block reads its own Loop, not the box', async () => {
      given = triangles(['a', 'b']);
      const [nodes, wires] = nested(loopOf('block', 'pieces', 'outer', 1), loopOf('box', 'feedback', 'inner', 3), 'outer');
      await same([[...nodes, put('inner', 'own', 'cascade.geo.LoopPiece')], [
        ...wires.filter(([, to]) => to[0] !== 'log' || to[2] !== 'a'),
        link(['outerL', 'loop'], ['own', 'loop']),
        link(['own', 'index', 1], ['log', 'a', 1]),
      ]]);
    });

    it('a block in a box in a block', async () => {
      given = triangles(['a', 'b']);
      const outer = loopOf('block', 'pieces', 'outer', 1);
      const middle = loopOf('box', 'feedback', 'middle', 2);
      const inner = loopOf('block', 'feedback', 'inner', 3, 'middle');
      const [nodes, wires] = nested(middle, inner, 'outer');
      await same([[...nodes, ...outer.nodes], [
        ...wires.filter(([, to]) => to[0] !== middle.feed[0] || to[2] !== middle.feed[1]),
        ...outer.wires,
        link(['given', 'geometry'], outer.feed),
        link(outer.piece, middle.feed),
        link(middle.result, outer.sink),
      ]], [...turns, ...turns]);
    });
  });
});
