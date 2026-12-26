/** Choosing which piece or step of a loop to look at changes what is shown, and nothing else. */
import { beforeAll, describe, expect, it } from 'vitest';
import type { Graph } from '@/nodes/Graph';
import { attachedTo, registerDefinitionNodes } from '@/nodes/definition/DefinitionNode';
import { chooseLoopPass, safeToRerun } from '@/nodes/definition/loopView';
import { loopViews, shownValue } from '@/nodes/loopShown';
import type { DefinitionNodeRegistration } from '../packages/runtime/src/types.js';
import { cook, cooksOf, edit, idle, loop, open, output, outputs, remap, useStudioLibraries, wire, within } from './studioLoopGraphs.js';

useStudioLibraries();
beforeAll(() => {
  registerDefinitionNodes([{
    kind: 'definition-v1', moduleId: 'cascade.viewtest.Paid',
    definition: { apiVersion: 1, runsOn: 'portable', inputs: { value: { kind: 'data', type: 'any', default: 0 } }, outputs: { value: { kind: 'data', type: 'any' } } },
    loadExecute: async () => ({ inputs, outputs: out }: any) => out.value.set(Number(inputs.value) + 1),
  } as unknown as DefinitionNodeRegistration]);
});

const shown = (graph: Graph, id: string, name: string) => {
  const node = graph.getNode(id)!;
  return shownValue(node, node.outputs.find(port => port.name === name)!);
};
const choose = (graph: Graph, id: string, index: number | null) => chooseLoopPass(graph.getNode(id)!, graph as never, index);
const view = (graph: Graph, id = 'loop') => loopViews.get(graph.getNode(id)!)!;

/** 0 -> 1 -> 3 -> 7 -> 15: each step doubles and adds one. */
const steps = (count: number) => open([
  loop({ initial: 0, steps: count }),
  within('previous', 'cascade.core.Previous'),
  within('map', 'cascade.core.Remap', { inputs: remap }),
  within('out', 'cascade.core.Output', { props: { outputIndex: 0 } }),
  { id: 'after', module: 'cascade.core.Null' },
], [wire('previous', 'value', 'map', 'value'), wire('map', 'result', 'out', 'input'), wire('loop', 'result', 'after', 'input')]);

describe('the pass a person looks at', () => {
  it('shows a Feedback step, and changes no output, state or cook count', async () => {
    const graph = await steps(4);
    const before = outputs(graph);
    const document = () => { const { nodes, connections } = graph.toJSON(); return JSON.stringify({ nodes, connections }); };
    const saved = document();
    expect(graph.getNode('after')!.inputs[0].value).toBe(15);
    const after = cooksOf(graph, 'after');
    const box = graph.getNode('loop')!;
    const version = box.outputVersion(box.outputs[0].id);
    expect(shown(graph, 'map', 'result')).toBe(output(graph, 'map', 'result'));
    await choose(graph, 'loop', 1);
    await idle(graph);
    expect(shown(graph, 'map', 'result')).toBe(3);
    expect(view(graph).passes.get(box)).toEqual({ kind: 'step', index: 1, count: 4 });
    expect([outputs(graph), after.count, box.outputVersion(box.outputs[0].id), box.cookState, document()])
      .toEqual([before, 0, version, 'clean', saved]);
    await choose(graph, 'loop', null);
    expect(shown(graph, 'map', 'result')).toBe(15);
  });

  it('follows the last when the count drops, and keeps the choice through a cook', async () => {
    const graph = await steps(4);
    await choose(graph, 'loop', 2);
    expect(shown(graph, 'map', 'result')).toBe(7);
    edit(graph, 'loop', 'steps', 2);
    await cook(graph);
    expect(shown(graph, 'map', 'result')).toBe(3);
    expect(view(graph).passes.get(graph.getNode('loop')!)).toMatchObject({ index: 1, count: 2 });
  });

  it('shows the latest of several quick choices', async () => {
    const graph = await steps(4);
    await Promise.all([choose(graph, 'loop', 0), choose(graph, 'loop', 2), choose(graph, 'loop', 1)]);
    expect(shown(graph, 'map', 'result')).toBe(3);
  });

  it('gives way to an edit, whose cook then has the choice', async () => {
    const graph = await steps(4);
    const looking = choose(graph, 'loop', 1);
    await Promise.resolve();
    edit(graph, 'loop', 'initial', 1);
    await looking;
    await idle(graph);
    expect([output(graph, 'loop', 'result'), shown(graph, 'map', 'result')]).toEqual([31, 7]);
  });

  it('does not rerun a loop with an unsafe node, and applies the choice when it next cooks', async () => {
    const graph = await open([
      loop({ initial: 0, steps: 3 }), within('previous', 'cascade.core.Previous'),
      within('paid', 'cascade.viewtest.Paid'), within('out', 'cascade.core.Output', { props: { outputIndex: 0 } }),
    ], [wire('previous', 'value', 'paid', 'value'), wire('paid', 'value', 'out', 'input')]);
    expect([safeToRerun(graph.getNode('paid')!), attachedTo(graph.getNode('previous')!) && safeToRerun(graph.getNode('previous')!)]).toEqual([false, true]);
    await choose(graph, 'loop', 0);
    expect([view(graph).waits, shown(graph, 'paid', 'value')]).toEqual([true, 3]);
    graph.getNode('loop')!.markDirty();
    await cook(graph);
    expect([view(graph).waits, shown(graph, 'paid', 'value'), output(graph, 'paid', 'value')]).toEqual([false, 1, 3]);
  });

  it('chooses in each of two nested loops', async () => {
    const graph = await open([
      loop({ initial: 0, steps: 2 }), within('previous', 'cascade.core.Previous'),
      within('inner', 'cascade.core.Feedback', { inputs: { steps: 3 } }),
      { ...within('innerPrevious', 'cascade.core.Previous'), parent: 'inner' },
      { ...within('map', 'cascade.core.Remap', { inputs: remap }), parent: 'inner' },
      { ...within('innerOut', 'cascade.core.Output', { props: { outputIndex: 0 } }), parent: 'inner' },
      within('out', 'cascade.core.Output', { props: { outputIndex: 0 } }),
    ], [wire('previous', 'value', 'inner', 'initial'), wire('innerPrevious', 'value', 'map', 'value'),
      wire('map', 'result', 'innerOut', 'input'), wire('inner', 'result', 'out', 'input')]);
    expect(shown(graph, 'map', 'result')).toBe(63);
    await choose(graph, 'inner', 0);
    expect(shown(graph, 'map', 'result')).toBe(15);
    await choose(graph, 'loop', 0);
    expect([shown(graph, 'map', 'result'), shown(graph, 'inner', 'result')]).toEqual([1, 7]);
    await choose(graph, 'inner', null);
    expect([shown(graph, 'map', 'result'), output(graph, 'map', 'result')]).toEqual([7, 63]);
  });

  it('shows a piece of a For Each block and of a For Each box', async () => {
    for (const block of [false, true]) {
      const parent = block ? {} : { parent: 'each' };
      const graph = await open([
        { id: 'grid', module: 'cascade.geo.Grid' },
        ...(block ? [{ id: 'start', module: 'cascade.geo.Loop' }, { id: 'each', module: 'cascade.geo.LoopEnd', props: { pieces: 'primitive' } }]
          : [{ id: 'each', module: 'cascade.geo.ForEach', props: { pieces: 'primitive' } }, { id: 'out', module: 'cascade.core.Output', props: { outputIndex: 0 }, ...parent }]),
        { id: 'piece', module: block ? 'cascade.geo.LoopPiece' : 'cascade.geo.Piece', ...parent },
      ], block ? [wire('grid', 'geometry', 'start', 'geometry'), wire('start', 'loop', 'piece', 'loop'), wire('piece', 'geometry', 'each', 'geometry'), wire('start', 'loop', 'each', 'loop', 1)]
        : [wire('grid', 'geometry', 'each', 'geometry'), wire('piece', 'geometry', 'out', 'input')]);
      const last = output(graph, 'piece', 'index') as number;
      expect(last, block ? 'block' : 'box').toBeGreaterThan(1);
      await choose(graph, 'each', 1);
      expect([shown(graph, 'piece', 'index'), output(graph, 'piece', 'index')]).toEqual([1, last]);
    }
  });
});
