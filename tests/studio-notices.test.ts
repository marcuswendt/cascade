/**
 * What a node says with `context.warn` in Studio stays with the outputs it was
 * said of: replaced with them, kept with them, and never from a cook whose
 * outputs nobody saw.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Graph } from '@/nodes/Graph';
import { noticesOf, speakersBehind } from '@/nodes/nodeNotices';
import type { Node } from '@/nodes/Node';
import { registerDefinitionNodes } from '@/nodes/definition/DefinitionNode';
import { loopWorkers } from '@/nodes/definition/loopThread';
import { builtinNodeRegistration } from '../packages/runtime/src/builtins/index.js';
import type { NodeDefinition, NodeExecutionContext } from '../packages/contracts/src/index.js';
import { channelWorker, type StartedWorker } from './loopChannelWorker.js';
import { cook, cooksOf, edit, open, unsettled, useStudioLibraries, wire, type Entry, type Wire } from './studioLoopGraphs.js';

useStudioLibraries();

const definition = {
  apiVersion: 1,
  runsOn: 'portable',
  inputs: { in: { kind: 'data', type: 'any', default: null }, say: { kind: 'data', type: 'string', default: '' } },
  outputs: { out: { kind: 'data', type: 'any' } },
} as const satisfies NodeDefinition;
const triggered = { ...definition, inputs: { ...definition.inputs, fire: { kind: 'trigger' } } } as const satisfies NodeDefinition;

/** What a cook waits for once it has spoken. */
let gate: Promise<void> | undefined;
let begun = 0;
async function execute({ inputs, outputs, warn }: NodeExecutionContext<typeof definition>) {
  begun += 1;
  for (const message of (inputs.say ?? '').split('|')) if (message) warn!(message);
  const waits = gate;
  if (waits) {
    await waits;
    warn!('late');
  }
  if (inputs.say === 'fail') throw new Error('it broke');
  outputs.out.set(inputs.say);
}

beforeAll(() => {
  registerDefinitionNodes([
    { kind: 'definition-v1', moduleId: 'cascade.saytest.Say', definition, loadExecute: async () => execute },
    { kind: 'definition-v1', moduleId: 'cascade.saytest.Fired', definition: triggered, loadExecute: async () => execute as never },
  ] as never);
});
beforeEach(() => { gate = undefined; });

const say = (id: string, message = '', rest = {}): Entry => ({ id, module: 'cascade.saytest.Say', inputs: { say: message }, ...rest });
const feeds = (from: string, to: string): Wire => wire(from, 'out', to, 'in');
const heard = (graph: Graph, id: string) => noticesOf(graph.getNode(id)!);
const turn = () => new Promise(resolve => setTimeout(resolve, 0));
function hold(): () => void {
  let release = (): void => {};
  gate = new Promise(resolve => { release = resolve; });
  return () => { gate = undefined; release(); };
}

describe('the notices of a node', () => {
  it('are what its latest cook said, each message once', async () => {
    const graph = await open([say('a', 'dim|dim|flat')], []);
    expect(heard(graph, 'a')).toEqual(['dim', 'flat']);
    edit(graph, 'a', 'say', 'flat');
    await cook(graph);
    expect(heard(graph, 'a')).toEqual(['flat']);
    edit(graph, 'a', 'say', '');
    await cook(graph);
    expect(heard(graph, 'a')).toEqual([]);
  });

  it('stay while the node is unchanged, and are not saved', async () => {
    const graph = await open([say('a', 'dim'), say('b')], [feeds('a', 'b')]);
    const cooks = cooksOf(graph, 'a');
    edit(graph, 'b', 'say', 'other');
    await cook(graph);
    expect([cooks.count, heard(graph, 'a'), heard(graph, 'b')]).toEqual([0, ['dim'], ['other']]);
    edit(graph, 'a', 'say', 'unsaved-message');
    await cook(graph);
    graph.getNode('a')!.inputs.find(port => port.name === 'say')!.value = '';
    expect(JSON.stringify(graph.toJSON())).not.toContain('unsaved-message');
    expect(graph.getNode('a')!.warning).toBeNull();
  });

  it('are there when the scheduler tells its listeners that the node is clean', async () => {
    const graph = await open([say('a')], []);
    const node = graph.getNode('a')!;
    const seen: (readonly string[])[] = [];
    edit(graph, 'a', 'say', 'dim');
    const stop = graph.scheduler.subscribe(() => { if (node.cookState === 'clean') seen.push(noticesOf(node)); });
    await cook(graph);
    stop();
    expect(seen[0]).toEqual(['dim']);
  });

  it('go when it is bypassed, fails or gets another function', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const graph = await open([say('a', 'dim'), say('b', 'dim'), say('c', 'dim')], []);
    graph.getNode('a')!.bypass = true;
    graph.getNode('a')!.markDirty();
    edit(graph, 'b', 'say', 'fail');
    graph.getNode('c')!.setFunction(() => {});
    await cook(graph);
    expect(['a', 'b', 'c'].map(id => heard(graph, id))).toEqual([[], [], []]);
    expect(graph.getNode('b')!.error?.message).toBe('it broke');
    vi.restoreAllMocks();
  });

  it('stay on a node that waits for its next trigger, whose outputs stand', async () => {
    const graph = await open([say('a', 'dim', { module: 'cascade.saytest.Fired' })], []);
    const node = graph.getNode('a')!;
    expect(heard(graph, 'a')).toEqual([]);
    await node.inputs.find(port => port.name === 'fire')!.onTrigger!();
    expect(heard(graph, 'a')).toEqual(['dim']);
    edit(graph, 'a', 'say', 'not fired');
    await cook(graph);
    expect(heard(graph, 'a')).toEqual(['dim']);
  });

  it('are none from a cook that was superseded', async () => {
    const graph = await open([say('a', 'first')], []);
    const before = begun;
    const release = hold();
    edit(graph, 'a', 'say', 'abandoned');
    const running = graph.execute().catch(() => {});
    while (begun === before) await turn();
    // What was said of the outputs still on the node.
    expect(heard(graph, 'a')).toEqual(['first']);
    edit(graph, 'a', 'say', 'last');
    release();
    await running;
    await cook(graph);
    expect(heard(graph, 'a')).toEqual(['last']);
  });

  it('are none from a cook that timed out, before or after its limit', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const graph = await open([say('a', 'first')], []);
    const node = graph.getNode('a')!;
    node.executionTimeout = 30;
    const release = hold();
    edit(graph, 'a', 'say', 'too slow');
    await cook(graph);
    expect(node.error?.message).toContain('timeout');
    expect(heard(graph, 'a')).toEqual([]);
    release();
    await turn();
    expect(heard(graph, 'a')).toEqual([]);
    edit(graph, 'a', 'say', 'quick');
    await cook(graph);
    expect([unsettled(graph), heard(graph, 'a')]).toEqual([[], ['quick']]);
    vi.restoreAllMocks();
  });
});

describe.each([['on the page', false], ['in the worker', true]])('a loop %s', (_, inWorker) => {
  const { start } = loopWorkers;
  const started: StartedWorker[] = [];
  /** What Transform says, by its x. */
  let words: (x: number) => string | undefined;

  beforeEach(() => {
    Object.assign(loopWorkers, { on: inWorker, failed: false, start: () => channelWorker(started) });
    words = () => 'moved';
    const registration = builtinNodeRegistration('cascade.geo.Transform')!;
    const load = registration.loadExecute.bind(registration);
    vi.spyOn(registration, 'loadExecute').mockImplementation(async environment => {
      const run = await load(environment);
      return async context => {
        const said = words((context.inputs as { translate: number[] }).translate[0]);
        if (said) context.warn?.(said);
        await run(context);
      };
    });
  });
  afterEach(() => {
    for (const { port, ended } of started.splice(0)) if (!ended) port.terminate();
    Object.assign(loopWorkers, { on: false, failed: false, start });
    vi.restoreAllMocks();
  });

  const geo = (id: string, module: string, rest = {}): Entry => ({ id, module: `cascade.geo.${module}`, ...rest });
  const g = (from: string, to: string, input = 'geometry') => wire(from, 'geometry', to, input);
  const nodes = [
    geo('cells', 'Grid', { inputs: { rows: 3, columns: 4 } }),
    geo('each', 'ForEach', { props: { pieces: 'primitive' } }),
    geo('piece', 'Piece', { parent: 'each' }),
    geo('move', 'Transform', { parent: 'each', inputs: { translate: [1, 0, 0] } }),
    { id: 'each-out', module: 'cascade.core.Output', parent: 'each', props: { outputIndex: 0 } },
  ];
  const wires = [g('cells', 'each'), g('piece', 'move'), g('move', 'each-out', 'input')];
  const all = (graph: Graph) => Object.fromEntries(graph.nodes.filter(node => noticesOf(node).length).map(node => [node.id, noticesOf(node)]));

  it('gives a notice to the node inside that said it, once', async () => {
    const graph = await open(nodes, wires);
    expect([unsettled(graph), all(graph)]).toEqual([[], { move: ['moved'] }]);
    expect(started.reduce((sum, { runs }) => sum + runs, 0)).toBe(inWorker ? 1 : 0);
    expect(speakersBehind<Node>(graph.getNode('each')!, graph).map(({ id }) => id)).toEqual(['move']);
  });

  it('keeps it for pieces that did not change, and drops it once nothing says it', async () => {
    const graph = await open(nodes, wires);
    edit(graph, 'cells', 'rows', 4);
    await cook(graph);
    expect([unsettled(graph), all(graph)]).toEqual([[], { move: ['moved'] }]);
    words = () => undefined;
    edit(graph, 'move', 'translate', [2, 0, 0]);
    await cook(graph);
    expect([unsettled(graph), all(graph)]).toEqual([[], {}]);
  });

  it('is there when a listener first hears that the node inside is clean', async () => {
    const graph = await open(nodes, wires);
    const move = graph.getNode('move')!;
    words = x => `by ${x}`;
    const seen: (readonly string[])[] = [];
    edit(graph, 'move', 'translate', [3, 0, 0]);
    const stop = graph.scheduler.subscribe(() => { if (move.cookState === 'clean') seen.push(noticesOf(move)); });
    await cook(graph);
    stop();
    expect(seen[0]).toEqual(['by 3']);
  });

  it('leaves none from a cook that was superseded', async () => {
    const graph = await open(nodes, wires);
    const spoken: string[] = [];
    words = x => {
      // Superseded by the very cook that speaks: on the page a loop may never let go of the thread.
      if (!spoken.length) edit(graph, 'move', 'translate', [7, 0, 0]);
      spoken.push(`by ${x}`);
      return `by ${x}`;
    };
    edit(graph, 'move', 'translate', [5, 0, 0]);
    const seen = new Set<string>();
    const stop = graph.scheduler.subscribe(() => { for (const message of noticesOf(graph.getNode('move')!)) seen.add(message); });
    await graph.execute().catch(() => {});
    await cook(graph);
    stop();
    expect([unsettled(graph), all(graph), spoken[0]]).toEqual([[], { move: ['by 7'] }, 'by 5']);
    expect([...seen]).toEqual(['moved', 'by 7']);
  });
});

describe('speakersBehind', () => {
  const ids = (graph: Graph, viewed: string) => speakersBehind<Node>(graph.getNode(viewed)!, graph).map(({ id }) => id);

  it('finds the viewed node and all that feeds it, nearest first, each once', async () => {
    const graph = await open(
      [say('far', 'x'), say('quiet'), say('left', 'x'), say('seen', 'x'), say('after', 'x'), say('apart', 'x')],
      [feeds('far', 'quiet'), feeds('quiet', 'left'), feeds('left', 'seen'), wire('far', 'out', 'seen', 'say', 1), feeds('seen', 'after')],
    );
    expect(ids(graph, 'seen').sort()).toEqual(['far', 'left', 'seen']);
    expect(ids(graph, 'seen')[0]).toBe('seen');
    expect(ids(graph, 'quiet')).toEqual(['far']);
    expect(ids(graph, 'far')).toEqual(['far']);
  });

  it('looks inside a subnet, and past a loop block drawn with wires', async () => {
    const graph = await open([
      say('before', 'x'), { id: 'start', module: 'cascade.geo.Loop' }, { id: 'piece', module: 'cascade.geo.LoopPiece' },
      say('body', 'x'), { id: 'end', module: 'cascade.geo.LoopEnd' },
      { id: 'net', module: 'cascade.core.Subnet' }, say('inner', 'x', { parent: 'net' }),
    ], [
      wire('before', 'out', 'start', 'geometry'), wire('start', 'loop', 'piece', 'loop'), wire('start', 'loop', 'end', 'loop', 1),
      wire('piece', 'geometry', 'body', 'in'), wire('body', 'out', 'end', 'geometry'),
    ]);
    expect(graph.loopBlocks?.bodies.get(graph.getNode('end')!)?.map(({ id }) => id)).toContain('body');
    // The values here are no geometry, so the block fails; only the walk is of interest.
    const walked = speakersBehind<Node>(graph.getNode('net')!, graph).map(({ id }) => id);
    expect(walked).toEqual(['inner']);
    expect(ids(graph, 'end')).toContain('before');
    expect(ids(graph, 'body')).toContain('before');
  });
});
