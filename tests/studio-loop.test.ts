/**
 * A loop box gives the same values in Studio as in the runtime: one
 * document, cooked by both. How the box is scheduled is `loop-boxes.test.ts`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerDefinitionNodes } from '@/nodes/definition/DefinitionNode';
import { moduleNodeFunction } from '@/nodes/definition/projectDefinition';
import { exportStudio } from '../src/cli/studioExport.js';
import type { Geometry } from '../packages/contracts/src/index.js';
import type { DefinitionNodeRegistration } from '../packages/runtime/src/types.js';
import { both, cook, cooksOf, edit, headless, idle, loop, open, output, outputs, remap, unsettled, useStudioLibraries, wire, within, type Entry, type Wire } from './studioLoopGraphs.js';

describe('a loop box in Studio and in the runtime', () => {
  useStudioLibraries();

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
