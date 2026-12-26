/**
 * A loop gives the same values from the worker as on the page. The worker here
 * is its real server behind a message channel, so values are cloned as they are
 * between threads, but on this thread. A real browser worker is not tested here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Graph } from '@/nodes/Graph';
import { loopViews } from '@/nodes/loopShown';
import { loopPlaces } from '@/nodes/loopViewStore';
import { chooseLoopPass } from '@/nodes/definition/loopView';
import { serveLoops, type LoopServerPort } from '@/nodes/definition/loopServe';
import { loopWorkers, type LoopWorkerPort } from '@/nodes/definition/loopThread';
import { clock, watchLimits } from '@/nodes/definition/loopWatch';
import { channelWorker as channel, type StartedWorker } from './loopChannelWorker.js';
import type { Geometry } from '../packages/contracts/src/index.js';
import { sameValue } from '../packages/runtime/src/pieceMemory.js';
import { RuntimeGraphCook } from '../packages/runtime/src/runtimeGraphCook.js';
import { cook, edit, loop, open, output, outputs, unsettled, useStudioLibraries, wire, within, type Entry, type Wire } from './studioLoopGraphs.js';

useStudioLibraries();

const started: StartedWorker[] = [];
const runs = () => started.reduce((sum, worker) => sum + worker.runs, 0);
const channelWorker = (serve?: (port: LoopServerPort) => void) => channel(started, serve);

const { start } = loopWorkers;
beforeEach(() => { Object.assign(loopWorkers, { on: true, failed: false, start: () => channelWorker() }); });
afterEach(() => {
  for (const { port, ended } of started.splice(0)) if (!ended) port.terminate();
  Object.assign(loopWorkers, { on: false, failed: false, start });
  vi.restoreAllMocks();
});

const at = (parent: string, id: string, module: string, rest = {}): Entry => ({ id, module: `cascade.geo.${module}`, parent, ...rest });
const out = (parent: string): Entry => ({ id: `${parent}-out`, module: 'cascade.core.Output', parent, props: { outputIndex: 0 } });
const top = (id: string, module: string, rest = {}): Entry => ({ id, module: `cascade.geo.${module}`, ...rest });
const g = (from: string, to: string, input = 'geometry', index = 0) => wire(from, 'geometry', to, input, index);
const primitives = { props: { pieces: 'primitive' } };
const moved = { inputs: { translate: [1, 0, 0] } };
const packed = { props: { pack: true } };
const outside = [top('cells', 'Grid', { inputs: { rows: 3, columns: 4 } }), top('box', 'Box'), top('cutter', 'Box', { inputs: { size: [0.5, 3, 0.5] } })];

type Case = [Entry[], Wire[], ((graph: Graph) => void)?];

/** For Each cell of a grid, `body`, whose last node is `last`. */
const each = (last: string, body: Entry[], wires: Wire[]): Case => [
  [...outside, top('each', 'ForEach', primitives), at('each', 'piece', 'Piece'), ...body, out('each')],
  [g('cells', 'each'), ...wires, g(last, 'each-out', 'input')],
];
const plain = each('move', [at('each', 'move', 'Transform', moved)], [g('piece', 'move')]);
const boolean = each('cut', [at('each', 'move', 'Transform', { inputs: { translate: [0.2, 0, 0] } }), at('each', 'cut', 'Boolean', { props: { operation: 'subtract' } })],
  [g('box', 'move'), g('move', 'cut', 'a'), g('cutter', 'cut', 'b', 1)]);
const shared = each('both', [at('each', 'one', 'CopyToPoints', packed), at('each', 'two', 'CopyToPoints', packed), at('each', 'both', 'Merge')],
  [g('box', 'one', 'source'), g('piece', 'one', 'target', 1), g('box', 'two', 'source'), g('piece', 'two', 'target', 1), g('one', 'both', 'input_0'), g('two', 'both', 'input_1', 1)]);

const cases: Record<string, Case> = {
  'a For Each box': plain,
  'a Loop End in Pieces': [
    [...outside, top('start', 'Loop'), top('piece', 'LoopPiece'), top('move', 'Transform', moved), top('each', 'LoopEnd', { props: { mode: 'pieces', pieces: 'primitive' } })],
    [g('cells', 'start'), wire('start', 'loop', 'piece', 'loop'), wire('start', 'loop', 'each', 'loop', 1), g('piece', 'move'), g('move', 'each')],
  ],
  'a loop in a loop': each('inner', [at('each', 'inner', 'ForEach', primitives), at('inner', 'part', 'Piece'), at('inner', 'lift', 'Transform', moved), out('inner')],
    [g('piece', 'inner'), g('part', 'lift'), g('lift', 'inner-out', 'input')]),
  'Boolean': boolean,
  'packed copies': each('copy', [at('each', 'copy', 'CopyToPoints', packed)], [g('box', 'copy', 'source'), g('piece', 'copy', 'target', 1)]),
  'a volume': each('mesh', [at('each', 'volume', 'MeshToVolume', { inputs: { divisions: 12 } }), at('each', 'mesh', 'VolumeToMesh')], [g('box', 'volume'), g('volume', 'mesh')]),
  'a bypassed node': [plain[0], plain[1], graph => { graph.getNode('move')!.bypass = true; }],
  'an outside value two nodes share': shared,
};

async function cooked([nodes, wires, change]: Case, inWorker: boolean): Promise<Graph> {
  loopWorkers.on = inWorker;
  const graph = await open(nodes, wires);
  if (change) {
    change(graph);
    for (const node of graph.nodes) node.markDirty();
    await cook(graph);
  }
  return graph;
}

const result = (graph: Graph) => output(graph, 'each', 'geometry') as Geometry;
const passesOf = (graph: Graph) => graph.nodes.flatMap(node => {
  const view = loopViews.get(node);
  return view ? [[node.id, ...[view.passes, view.last].map(passes => [...passes].map(([shown, info]) => [shown.id, info]))]] : [];
});

describe('a loop on the page and in the worker', () => {
  it.each(Object.keys(cases))('gives the same values: %s', async name => {
    // One graph, so that both routes are given the same objects: shapes are the same only as themselves.
    const graph = await cooked(cases[name], false);
    const [here, passes] = [outputs(graph), passesOf(graph)];
    expect(result(graph).pointCount).toBeGreaterThan(0);
    expect([unsettled(graph), runs(), passes.length]).toEqual([[], 0, 1]);
    loopWorkers.on = true;
    graph.getNode('each')!.markDirty();
    await cook(graph);
    expect([unsettled(graph), runs()]).toEqual([[], 1]);
    const there = outputs(graph);
    expect(there.each.geometry).not.toBe(here.each.geometry);
    for (const id of Object.keys(here)) expect(sameValue(here[id], there[id]), id).toBe(true);
    expect(passesOf(graph)).toEqual(passes);
  });

  it('keeps an outside shape one object, also in the next cook', async () => {
    const graph = await cooked(shared, true);
    const box = output(graph, 'box', 'geometry');
    const shapes = () => (result(graph) as unknown as { packed: { shapes: object[] } }).packed.shapes;
    expect([shapes().length, shapes()[0] === box]).toEqual([1, true]);
    edit(graph, 'cells', 'rows', 4);
    await cook(graph);
    expect([started.length, runs()]).toEqual([1, 2]);
    expect([shapes().length, shapes()[0] === box]).toEqual([1, true]);
  });

  it('shows a failure on the node that failed, in the same words', async () => {
    // A flat grid is not a closed solid.
    const broken: Case = [boolean[0].map(node => node.id === 'cutter' ? top('cutter', 'Grid') : node), boolean[1]];
    const failures = (graph: Graph) => graph.nodes.map(node => [node.id, node.error?.message]);
    const page = await cooked(broken, false);
    const worker = await cooked(broken, true);
    expect(runs()).toBeGreaterThan(0);
    expect(worker.getNode('cut')!.error?.message).toBeTruthy();
    expect(failures(worker)).toEqual(failures(page));
  });
});

describe('a piece that has not changed', () => {
  /** How often `move` started in the runtime. */
  const startsOf = () => {
    const emit = vi.spyOn(RuntimeGraphCook.prototype as unknown as { emit(event: { type: string; nodeId?: string }): void }, 'emit');
    return () => emit.mock.calls.splice(0).filter(([event]) => event.type === 'node:start' && event.nodeId === 'move').length;
  };

  it('is not run again, unless it is the last or the one shown', async () => {
    const starts = startsOf();
    const graph = await cooked(plain, true);
    const first = result(graph);
    expect(starts()).toBe(6);
    const again = async () => { graph.getNode('each')!.markDirty(); await cook(graph); return starts(); };
    expect(await again()).toBe(1);
    expect(sameValue(result(graph), first)).toBe(true);
    await chooseLoopPass(graph.getNode('each')!, graph, 2);
    starts();
    expect(await again()).toBe(2);
    expect(sameValue(result(graph), first)).toBe(true);
    expect([unsettled(graph), started.length]).toEqual([[], 1]);
  });

  it('runs again when a node in the loop changes, with the result of the page', async () => {
    const starts = startsOf();
    const [worker, page] = [await cooked(plain, true), await cooked(plain, false)];
    starts();
    for (const graph of [worker, page]) {
      loopWorkers.on = graph === worker;
      edit(graph, 'move', 'translate', [0, 2, 0]);
      await cook(graph);
      expect(starts()).toBe(6);
    }
    expect(sameValue(result(worker), result(page))).toBe(true);
  });
});

describe('a chosen pass', () => {
  const nested = cases['a loop in a loop'];
  const show = (graph: Graph, id: string, index: number | null) => chooseLoopPass(graph.getNode(id)!, graph, index);
  const seen = (graph: Graph) => {
    const view = loopViews.get(graph.getNode('each')!)!;
    return [passesOf(graph), view.waits, Object.fromEntries([...view.values ?? []].map(([node, values]) => [node.id, values]))];
  };

  it.each([[[['each', 2]]], [[['each', 3], ['inner', 0]]]] as [string, number][][][])('is the one the page would show: %j', async choices => {
    const page = await cooked(nested, false);
    const worker = await cooked(nested, true);
    const before = runs();
    for (const graph of [page, worker]) {
      loopWorkers.on = graph === worker;
      for (const [id, index] of choices) await show(graph, id, index);
    }
    // Only to look: the box keeps its result.
    expect(runs()).toBe(before + choices.length);
    expect(Object.keys(seen(page)[2]).length).toBeGreaterThan(0);
    expect(sameValue(seen(worker), seen(page))).toBe(true);
    // And in a whole cook.
    for (const graph of [page, worker]) {
      loopWorkers.on = graph === worker;
      edit(graph, 'cells', 'rows', 4);
      await cook(graph);
    }
    expect(runs()).toBe(before + choices.length + 1);
    expect(sameValue(seen(worker), seen(page))).toBe(true);
    expect(sameValue(result(worker), result(page))).toBe(true);
    for (const [id] of choices) await show(worker, id, null);
    expect(loopViews.get(worker.getNode('each')!)!.values).toBe(null);
  });
});

describe('a loop that cannot go', () => {
  it('says where it runs, and what keeps it on the page', async () => {
    const goes = await cooked(plain, true);
    const stays = await cooked(each('kept', [at('each', 'move', 'Transform', moved), { id: 'kept', module: 'cascade.core.Cache', parent: 'each' }],
      [g('piece', 'move'), g('move', 'kept', 'value')]), true);
    expect(loopPlaces.get(goes.getNode('each')!)).toBe('In the background');
    expect(loopPlaces.get(stays.getNode('each')!)).toBe('On the page: kept keeps its value on the host');
  });

  it('stays on the page for a Feedback', async () => {
    const feedback = await open([loop({ initial: 1, steps: 3 }), within('previous', 'cascade.core.Previous'), out('loop')], [wire('previous', 'value', 'loop-out', 'input')]);
    expect([unsettled(feedback), runs()]).toEqual([[], 0]);
  });

  it('cooks on the page when a value cannot cross, and the next loop still goes', async () => {
    const graph = await cooked(plain, true);
    const cells = graph.getNode('cells')!.outputs[0];
    const given = cells.value as Geometry;
    const memory = new Float64Array(new SharedArrayBuffer(given.point.P.data.byteLength));
    memory.set(given.point.P.data as Float64Array);
    cells.setValue({ ...given, point: { ...given.point, P: { ...given.point.P, data: memory } } } as never);
    graph.getNode('each')!.markDirty();
    await cook(graph);
    expect([unsettled(graph), runs()]).toEqual([[], 1]);
    edit(graph, 'cells', 'rows', 5);
    await cook(graph);
    expect([unsettled(graph), runs()]).toEqual([[], 2]);
  });

  it.each([
    ['does not start', (): LoopWorkerPort => { throw new Error('no worker'); }],
    ['dies', () => {
      const port = channelWorker(() => {});
      const post = port.postMessage;
      port.postMessage = (message, transfer) => { post(message, transfer); setTimeout(() => port.onerror?.({ message: 'out of memory' }), 0); };
      return port;
    }],
  ])('cooks on the page, now and later, when the worker %s', async (_, make) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const tried = vi.fn(make);
    loopWorkers.start = tried;
    const graph = await cooked(plain, true);
    const first = result(graph).pointCount;
    edit(graph, 'cells', 'rows', 5);
    await cook(graph);
    expect(unsettled(graph)).toEqual([]);
    expect(result(graph).pointCount).toBeGreaterThan(first);
    expect(tried).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.filter(([text]) => String(text).includes('[loops]')).length).toBe(1);
  });
});

describe('the worker of a graph', () => {
  it('is one for all its loops, and ends with the graph', async () => {
    const [nodes, wires] = plain;
    const again = (id: string) => outside.some(node => node.id === id) ? id : `${id}2`;
    const graph = await cooked([
      [...nodes, ...nodes.slice(outside.length).map(node => ({ ...node, id: again(node.id), ...(node.parent ? { parent: again(node.parent) } : {}) }))],
      [...wires, ...wires.map(([[a, i, p], [b, j, q]]): Wire => [[again(a), i, p], [again(b), j, q]])],
    ], true);
    expect([unsettled(graph), started.length, runs()]).toEqual([[], 1, 2]);
    expect(sameValue(result(graph), output(graph, 'each2', 'geometry'))).toBe(true);
    graph.closeTextures();
    expect(started[0].ended).toBe(true);
  });

  it('publishes nothing of a cook that was superseded', async () => {
    const graph = await cooked(plain, true);
    const port = graph.getNode('each')!.outputs[0];
    const set = port.setValue.bind(port);
    const seen: number[] = [];
    port.setValue = (value: Geometry) => { seen.push(value.pointCount); return set(value); };
    edit(graph, 'cells', 'rows', 5);
    const first = graph.execute().catch(() => {});
    while (runs() < 2) await new Promise(resolve => setTimeout(resolve, 0));
    edit(graph, 'cells', 'rows', 7);
    await first;
    await cook(graph);
    expect(unsettled(graph)).toEqual([]);
    const page = await cooked([plain[0].map(node => node.id === 'cells' ? top('cells', 'Grid', { inputs: { rows: 7, columns: 4 } }) : node), plain[1]], false);
    expect(sameValue(result(graph), result(page))).toBe(true);
    expect([...new Set(seen)]).toEqual([result(page).pointCount]);
  });
});

/** Loads, starts `nodeId`, and then never gives its thread back. */
const stuckIn = (nodeId: string) => (port: LoopServerPort): void => {
  port.onmessage = ({ data }) => { if ('run' in data) data.starts.postMessage([nodeId, clock()]); };
  port.postMessage({ ready: true });
};
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe('a worker that does not answer', () => {
  /** The first worker is stuck; any after it are real. */
  const firstStuck = (nodeId: string) => { loopWorkers.start = () => channelWorker(started.length ? serveLoops : stuckIn(nodeId)); };

  it('is ended when its loop is superseded, and a new one cooks the newer loop', async () => {
    const graph = await cooked(plain, false);
    loopWorkers.on = true;
    firstStuck('move');
    edit(graph, 'cells', 'rows', 5);
    const first = graph.execute().catch(() => {});
    while (runs() < 1) await wait(0);
    edit(graph, 'cells', 'rows', 7);
    await first;
    await cook(graph);
    expect([unsettled(graph), started.map(({ ended }) => ended), loopWorkers.failed]).toEqual([[], [true, false], false]);
    const page = await cooked([plain[0].map(node => node.id === 'cells' ? top('cells', 'Grid', { inputs: { rows: 7, columns: 4 } }) : node), plain[1]], false);
    expect(sameValue(result(graph), result(page))).toBe(true);
  });

  it('is ended when a node passes its limit, which shows on that node', async () => {
    const graph = await cooked(plain, false);
    loopWorkers.on = true;
    loopWorkers.start = () => channelWorker(stuckIn('move'));
    graph.getNode('move')!.executionTimeout = 60;
    edit(graph, 'cells', 'rows', 5);
    await cook(graph);
    expect(graph.getNode('move')!.error?.message).toBe('Node execution timeout after 60ms');
    expect([started.every(({ ended }) => ended), loopWorkers.failed]).toEqual([true, false]);
    const before = started.length;
    loopWorkers.start = () => channelWorker();
    edit(graph, 'cells', 'rows', 6);
    await cook(graph);
    expect([unsettled(graph), started.length]).toEqual([[], before + 1]);
  });

  it('is not blamed while its nodes keep starting, nor between nodes', async () => {
    const { port1, port2 } = new MessageChannel();
    const stuck = vi.fn();
    const end = watchLimits(new Map([['a', 50], ['b', 50]]), port1, stuck);
    for (let turn = 0; turn < 20; turn += 1) {
      port2.postMessage([turn % 2 ? 'a' : 'b', clock()]);
      await wait(20);
    }
    port2.postMessage([undefined, clock()]);
    await wait(400);
    expect(stuck).not.toHaveBeenCalled();
    port2.postMessage(['a', clock()]);
    await vi.waitFor(() => expect(stuck).toHaveBeenCalledTimes(1), 3000);
    expect(stuck.mock.calls[0][0]).toMatchObject({ nodeId: 'a', message: 'Node execution timeout after 50ms' });
    end();
  });
});
