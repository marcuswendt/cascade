/**
 * Opening a .cascade file in Studio and saving or undoing never loses a wire or
 * a field. A save used to write only what the live graph understood: a wire
 * whose port did not exist yet (a broken module, a Switch behind one) was gone,
 * and so was every field Studio does not read.
 *
 * What a save may still add: source, module, port names on wires, default
 * inputs and class props.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Graph } from '@/nodes/Graph';
import { setProjectModuleCompiler } from '@/engine/nodeModuleLoader';
import { clearHistory, popRedo, popUndo, recordSnapshotImmediate } from '@/editor/stores/historyStore';
import '@/nodes/core';

type Json = Record<string, any>;

const goodModule = `
export const definition = {
  apiVersion: 1, label: 'Good', runsOn: 'portable',
  inputs: { value: { kind: 'data', type: 'float', default: 1 }, other: { kind: 'data', type: 'float', default: 2 } },
  outputs: { result: { kind: 'data', type: 'float' } },
  props: {
    scale: { type: 'float', default: 2 },
    amount: { type: 'float', default: 3 },
    tint: { type: 'color', default: [0, 0, 0, 1] },
  },
};
export function execute(context) { context.outputs.result.set(context.inputs.value * context.props.scale); }
`;

const good = (id: string, more: Json = {}): Json => ({ id, module: 'project.Good', source: 'project', position: [0, 0], ...more });
const broken = (id: string, more: Json = {}): Json => ({ id, module: 'project.Broken', source: 'project', position: [0, 0], ...more });
const doc = (nodes: Json[], connections: unknown[] = [], more: Json = {}): Json => ({ version: '0.2', nodes, connections, ...more });
const copy = <T>(value: T): T => structuredClone(value);
const opened: Graph[] = [];
const open = (file: Json): Graph => { const graph = Graph.fromJSON(file); opened.push(graph); return graph; };
const load = (file: Json) => open(copy(file));
/** The saved file as it lands on disk. */
const save = (graph: Graph): Json => JSON.parse(JSON.stringify(graph.toJSON()));
const nodeIn = (saved: Json, id: string): Json => saved.nodes.find((node: Json) => node.id === id);

async function settle(graph: Graph): Promise<void> {
  for (let pass = 0; pass < 6; pass++) {
    await graph.modulesArrived();
    graph.nodes.forEach(node => node.markDirty());
    await graph.execute().catch(() => {});
    graph.restoreConnections();
  }
  graph.markConnectionsSettled();
}

/** What undo does: snapshot before the edit, edit, take the snapshot back. */
function undone(graph: Graph, edit: (graph: Graph) => void): Graph {
  recordSnapshotImmediate(graph, null, null);
  edit(graph);
  return open(popUndo(graph, null, null)!.json);
}

/** Wire ends without the port names a save may add. */
const wireKeys = (wires: any[] = []) => wires.map(wire => Array.isArray(wire)
  ? `${wire[0][0]}.${wire[0][2] ?? wire[0][1]}>${wire[1][0]}.${wire[1][2] ?? wire[1][1]}`
  : `${wire.source.nodeId}.${wire.source.outputName}>${wire.target.nodeId}.${wire.target.inputName}`);

/** Every authored field of every node, annotation and the top level is still there, as written. */
function expectKept(saved: Json, file: Json): void {
  for (const [key, value] of Object.entries(file)) {
    if (['nodes', 'annotations', 'connections', 'metadata'].includes(key)) continue;
    expect(saved[key], key).toEqual(value);
  }
  for (const [key, value] of Object.entries(file.metadata ?? {})) {
    if (key !== 'modified') expect(saved.metadata[key], `metadata.${key}`).toEqual(value);
  }
  for (const list of ['nodes', 'annotations']) {
    for (const element of file[list] ?? []) {
      const now = saved[list]?.find((each: Json) => each.id === element.id);
      expect(now, `${list} ${element.id}`).toBeDefined();
      for (const [key, value] of Object.entries(element)) {
        const where = `${element.id}.${key}`;
        if (key === 'inputs' && Array.isArray(value)) expect(now[key], where).toEqual(expect.arrayContaining(value));
        else if (key === 'inputs' || key === 'props') expect(now[key], where).toEqual(expect.objectContaining(value as object));
        else expect(now[key], where).toEqual(value);
      }
    }
  }
  expect(wireKeys(saved.connections)).toEqual(wireKeys(file.connections));
}

/** The four moments a file is written: at once, after a cook, after an undo, after an undo of a cooked graph. */
async function expectKeptThroughout(file: Json): Promise<void> {
  expectKept(save(load(file)), file);
  const cooked = load(file);
  await settle(cooked);
  expectKept(save(cooked), file);
  const back = undone(cooked, graph => { graph.nodes[0].position = { x: 999, y: 999 }; });
  expectKept(save(back), file);
  await settle(back);
  expectKept(save(back), file);
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  clearHistory();
  setProjectModuleCompiler(async (name: string) => {
    if (name.includes('Good')) return goodModule;
    if (name.includes('Broken')) return 'export const definition = {{{';
    throw new Error(`no module ${name}`);
  });
});
afterEach(async () => {
  // A broken module warns when its compile ends: wait, or it warns after the test, or the whole file, is over.
  // Its node then waits for a cook on a timer, which warns too: call that off.
  const graphs = opened.splice(0);
  await Promise.all(graphs.map(graph => graph.modulesArrived()));
  await new Promise(resolve => setTimeout(resolve, 0));
  graphs.forEach(graph => graph.scheduler.dispose());
  await Promise.all(graphs.map(graph => graph.scheduler.whenIdle()));
  setProjectModuleCompiler(null);
  vi.restoreAllMocks();
});

describe('a save with no edit keeps every wire', () => {
  it('between working nodes', () => expectKeptThroughout(doc(
    [good('a'), good('b'), good('c')],
    [[['b', 0, 'result'], ['c', 0, 'value']], [['a', 0, 'result'], ['b', 0, 'value']], [['a', 0, 'result'], ['c', 1, 'other']]],
  )));

  it('from and to a broken module, in file order', () => expectKeptThroughout(doc(
    [good('a'), broken('x'), good('b')],
    [[['x', 0, 'out'], ['b', 0, 'value']], [['a', 0, 'result'], ['b', 1, 'other']], [['a', 0, 'result'], ['x', 0, 'in']]],
  )));

  it('to a missing module, and to a node that is not there', () => expectKeptThroughout(doc(
    [good('a'), { id: 'm', module: 'project.Gone', source: 'project', position: [0, 0] }],
    [[['m', 0, 'out'], ['a', 0, 'value']], [['ghost', 0, 'out'], ['a', 1, 'other']]],
  )));

  it('into a Switch whose first source is broken', () => expectKeptThroughout(doc(
    [broken('x'), ...Array.from({ length: 5 }, (_, i) => good(`s${i}`)), { id: 'sw', module: 'cascade.core.Switch', source: 'stdlib', position: [0, 0], props: { index: 3 } }],
    [[['x', 0, 'out'], ['sw', 0, 'input_0']], ...Array.from({ length: 5 }, (_, i) => [[`s${i}`, 0, 'result'], ['sw', i + 1, `input_${i + 1}`]])],
  )));

  it('through Subnet ports', () => expectKeptThroughout(doc(
    [
      good('a'), broken('x'), good('b'),
      { id: 'box', module: 'cascade.core.Subnet', source: 'stdlib', position: [0, 0] },
      { id: 'in0', module: 'cascade.core.Input', source: 'stdlib', position: [0, 0], parent: 'box', props: { inputIndex: 0 } },
      { id: 'in1', module: 'cascade.core.Input', source: 'stdlib', position: [0, 0], parent: 'box', props: { inputIndex: 1, inputName: 'second' } },
      { id: 'out0', module: 'cascade.core.Output', source: 'stdlib', position: [0, 0], parent: 'box', props: { outputIndex: 0 } },
    ],
    [[['a', 0, 'result'], ['box', 0, 'input_0']], [['x', 0, 'out'], ['box', 1, 'second']], [['box', 0, 'output_0'], ['b', 0, 'value']]],
  )));

  it('written in the object form', () => expectKeptThroughout(doc(
    [good('a'), good('b')],
    [{ source: { nodeId: 'a', outputName: 'result' }, target: { nodeId: 'b', inputName: 'value' } }],
  )));

  it('after a pin before it was taken away', async () => {
    const graph = load(doc(
      [good('a'), good('b', { params: [{ name: 'one', value: 1, promoted: true }, { name: 'two', value: 2, promoted: true }] })],
      [[['a', 0, 'result'], ['b', 1, 'two']]],
    ));
    await settle(graph);
    expect(wireKeys(save(graph).connections)).toEqual(['a.result>b.two']);
    graph.getNode('b')!.setParameterPromoted('one', false);
    expect(wireKeys(save(graph).connections)).toEqual(['a.result>b.two']);
  });
});

describe('a save with no edit keeps every field', () => {
  it('Studio does not know', () => expectKeptThroughout(doc(
    [good('a', { note: 'mine', tags: ['x'], nested: { deep: [1, 2] } })],
    [],
    {
      $schema: 'x', custom: { keep: true },
      metadata: { name: 'Mine', created: '2026-01-01T00:00:00.000Z', client: 'one', tags: ['a'] },
      project: { packages: [{ path: './p', alias: 'p', pinned: true }], theme: 'dark' },
      annotations: [
        { id: 'note', type: 'text', position: { x: 1, y: 2 }, content: 'hi', author: 'me', size: { width: 3, height: 4, locked: true } },
        { id: 'group', type: 'Group', position: [0, 0], containedElements: ['a', 'gone'] },
      ],
      packages: [{ name: 'three', version: '0.180' }],
      assets: { manifest: [{ id: 'pic', path: 'pic.png', type: 'image', size: 10, hash: 'h' }], base: 'assets' },
      seed: 'words',
    },
  )));

  it('Studio reads and then left out', () => expectKeptThroughout(doc([
    good('a', {
      file: 'nodes/Good/index.ts', code: 'export {}', outputs: [{ name: 'result', portType: 'param' }], state: { cached: 1 },
      bypass: false, cook: false, comment: '  ', parent: 'nowhere', position: { x: 5, y: 6 },
    }),
    { id: 'old', type: 'cascade.core.Switch', position: [1, 2] },
    { id: 'skipped', module: 'Nodot', position: [1, 1], props: { a: 1 }, extra: 1 },
  ])));

  it('in props, also when equal to the default', () => expectKeptThroughout(doc([
    good('a', { props: { scale: 2, amount: { value: 3 }, tint: '#ffffff', unknown: { r: 1, g: 0, b: 0 }, vec: [1, 2, 3], nothing: null } }),
    good('b', { props: { scale: { value: 2, expression: '$F * 2' }, amount: { value: 4, label: 'mine' } } }),
    broken('x', { props: { any: 1, colour: '#ff0000' } }),
    { id: 'in', module: 'cascade.core.Input', source: 'stdlib', position: [0, 0], props: { inputIndex: 0, more: 1 } },
  ])));

  it('in old params', () => expectKeptThroughout(doc([
    good('a', { params: [{ name: 'scale', value: 2 }, { name: 'amount', value: 9, note: 'n' }] }),
    good('both', { params: [{ name: 'scale', value: 7 }], props: { scale: 8 } }),
    good('record', { params: { scale: 5 } }),
    broken('x', { params: [{ name: 'any', value: 1 }, { name: 'pin', value: 2, promoted: true }] }),
    { id: 'm', module: 'project.Gone', source: 'project', position: [0, 0], params: [{ name: 'any', value: 1 }] },
  ])));

  it('in inputs, wired, empty and as a record', () => expectKeptThroughout(doc(
    [
      good('a', { inputs: { value: 5, other: 2 } }),
      good('b', { inputs: [{ name: 'value', defaultValue: 4, dataType: 'float', note: 'n' }, { name: 'other', value: 6 }] }),
      good('c', { inputs: [{ name: 'value', defaultValue: null }, { name: 'other', defaultValue: '' }] }),
      broken('x', { inputs: [{ name: 'free', defaultValue: null, dataType: 'any' }] }),
    ],
    [[['a', 0, 'result'], ['b', 0, 'value']]],
  )));

  it('and does not say a param twice', async () => {
    const graph = load(doc([good('a', { params: [{ name: 'amount', value: 9 }] })]));
    await settle(graph);
    const saved = save(graph);
    // A definition's setting is public under props: the value moves there, once.
    expect(nodeIn(saved, 'a').props).toMatchObject({ amount: 9 });
    expect(nodeIn(saved, 'a').params).toBeUndefined();
    const again = load(saved);
    await settle(again);
    expect(again.getNode('a')!.rawParameterValue('amount')).toBe(9);
  });

  it('called mark on an annotation that is not a line', () => expectKeptThroughout(doc([good('a')], [], {
    annotations: [{ id: 'note', type: 'text', position: [0, 0], content: 'hi', mark: 'open' }],
  })));
});

describe('an edit is what gets saved', () => {
  it('for a prop, a param and an input', async () => {
    const graph = load(doc([
      good('a', { props: { scale: { value: 4, label: 'mine' } }, params: [{ name: 'amount', value: 9 }], inputs: { value: 5 } }),
      good('b', { inputs: [{ name: 'value', value: 5, note: 'n' }] }),
    ]));
    await settle(graph);
    graph.getNode('a')!.setParameter('scale', 6);
    graph.getNode('a')!.setParameter('amount', 10);
    graph.getNode('a')!.inputs.find(port => port.name === 'value')!.value = 7;
    graph.getNode('b')!.inputs.find(port => port.name === 'value')!.value = 8;
    const saved = save(graph);
    expect(nodeIn(saved, 'a').props).toEqual({ scale: { value: 6, label: 'mine' }, amount: 10 });
    expect(nodeIn(saved, 'a').params).toBeUndefined();
    expect(nodeIn(saved, 'a').inputs.value).toBe(7);
    expect(nodeIn(saved, 'b').inputs[0]).toEqual({ name: 'value', value: 8, note: 'n' });
    const again = open(saved);
    await settle(again);
    expect(again.getNode('a')!.rawParameterValue('amount')).toBe(10);
  });

  it('with what else the file said about a setting', async () => {
    const graph = load(doc([
      good('a', { props: { scale: { value: 4, note: 'why' } }, params: [{ name: 'amount', value: 9, note: 'old' }] }),
      good('b', { params: [{ name: 'amount', value: 9, promoted: true, note: 'pin' }] }),
    ]));
    await settle(graph);
    graph.getNode('a')!.setParameter('scale', 6);
    graph.getNode('a')!.setParameter('amount', 10);
    graph.getNode('b')!.setParameter('amount', 11);
    const saved = save(graph);
    expect(nodeIn(saved, 'a').props).toEqual({ scale: { value: 6, note: 'why' } });
    expect(nodeIn(saved, 'a').params).toEqual([{ name: 'amount', value: 10, note: 'old' }]);
    expect(nodeIn(saved, 'b').params).toEqual([{ name: 'amount', value: 11, promoted: true, note: 'pin' }]);
    const again = load(saved);
    await settle(again);
    expect(again.getNode('a')!.rawParameterValue('scale')).toBe(6);
    expect(again.getNode('a')!.rawParameterValue('amount')).toBe(10);
    expect(again.getNode('b')!.rawParameterValue('amount')).toBe(11);
  });

  it('for a setting the file made a pin, which stays one with its wire', async () => {
    const graph = load(doc(
      [good('a'), good('b', { params: [{ name: 'amount', value: 9, promoted: true, note: 'n' }] })],
      [[['a', 0, 'result'], ['b', 2, 'amount']]],
    ));
    await settle(graph);
    graph.getNode('b')!.setParameter('amount', 10);
    const again = load(save(graph));
    await settle(again);
    expect(again.getNode('b')!.rawParameterValue('amount')).toBe(10);
    expect(again.connections.map(wire => wire.to.nodeId)).toEqual(['b']);
  });

  it('for a setting the user made a pin and wired, also after an undo', async () => {
    const graph = load(doc([good('a'), good('b')]));
    await settle(graph);
    const b = graph.getNode('b')!;
    b.setParameterPromoted('amount', true);
    graph.connect(graph.getNode('a')!.outputs[0], b.inputs.find(port => port.name === 'amount')!);
    for (const again of [load(save(graph)), undone(graph, each => each.removeNode('b'))]) {
      await settle(again);
      expect(again.connections.map(wire => wire.to.nodeId)).toEqual(['b']);
      again.getNode('b')!.setParameterPromoted('amount', false);
      expect(save(again).connections ?? []).toEqual([]);
      expect(JSON.stringify(nodeIn(save(again), 'b'))).not.toContain('promoted');
    }
  });

  it('for the simple fields, and for one that is cleared', () => {
    const graph = load(doc([good('a', { comment: 'old', color: '#111111', bypass: true, position: { x: 1, y: 2 }, note: 'n' })], [], { metadata: { name: 'Old', client: 'c' } }));
    const node = graph.getNode('a')!;
    node.comment = '';
    node.setBypass(false);
    node.position = { x: 3, y: 4 };
    graph.project.name = 'New';
    const saved = save(graph);
    expect(nodeIn(saved, 'a')).toMatchObject({ position: [3, 4], color: '#111111', note: 'n' });
    expect(nodeIn(saved, 'a')).not.toHaveProperty('comment');
    expect(nodeIn(saved, 'a')).not.toHaveProperty('bypass');
    expect(saved.metadata).toMatchObject({ name: 'New', client: 'c' });
  });

  it('for a node pointed at another module', () => {
    const graph = load(doc([good('a', { file: 'nodes/Good/index.ts', state: { x: 1 }, note: 'n', props: { scale: 4 } })]));
    graph.retargetModule('a', 'project.GoodToo', 'project');
    const node = nodeIn(save(graph), 'a');
    expect(node).toMatchObject({ module: 'project.GoodToo', note: 'n', props: { scale: 4 } });
    expect(node).not.toHaveProperty('file');
    expect(node).not.toHaveProperty('state');
  });

  it('for a node that moved to a definition without the setting', async () => {
    const graph = load(doc([good('a', { params: [{ name: 'gone', value: 1 }], props: { scale: 4 } })]));
    await settle(graph);
    graph.retargetDefinition('a', 'project.GoodToo', 'project', undefined, { parameters: [{ name: 'scale', type: 'float', defaultValue: 2 }] });
    const node = nodeIn(save(graph), 'a');
    expect(JSON.stringify(node)).not.toContain('gone');
  });
});

describe('a waiting wire the user has overtaken does not come back', () => {
  const file = () => doc(
    [good('a'), good('b'), broken('x'), broken('y')],
    [
      [['x', 0, 'out'], ['b', 0, 'value']],
      [['x', 0, 'out'], ['b', 1]],
      { source: { nodeId: 'x', outputName: 'out' }, target: { nodeId: 'y', inputName: 'in' } },
      [['a', 0, 'result'], ['y', 0, 'in']],
    ],
  );

  it('when its node is deleted, and an undo brings it back', async () => {
    const graph = load(file());
    await settle(graph);
    const back = undone(graph, each => {
      each.removeNode('x');
      expect(wireKeys(save(each).connections)).toEqual(['a.result>y.in']);
      each.removeNode('y');
      expect(save(each).connections ?? []).toEqual([]);
    });
    expect(wireKeys(save(back).connections)).toEqual(wireKeys(file().connections));
    const redone = open(popRedo(back, null, null)!.json);
    expect(save(redone).connections ?? []).toEqual([]);
  });

  it('when its node is renamed, and the snapshot keeps the old name', async () => {
    const graph = load(file());
    const back = undone(graph, each => {
      each.renameElement('x', 'z');
      expect(wireKeys(save(each).connections)).toEqual(['z.out>b.value', 'z.out>b.1', 'z.out>y.in', 'a.result>y.in']);
    });
    expect(wireKeys(save(back).connections)).toEqual(wireKeys(file().connections));
  });

  it('when the user wires its input', async () => {
    const graph = load(file());
    await settle(graph);
    const [a, b] = [graph.getNode('a')!, graph.getNode('b')!];
    graph.connect(a.outputs[0], b.inputs[0]);
    expect(wireKeys(save(graph).connections)).toEqual(['x.out>b.1', 'x.out>y.in', 'a.result>y.in', 'a.result>b.value']);
    graph.connect(a.outputs[0], b.inputs[1]);
    expect(wireKeys(save(graph).connections)).toEqual(['x.out>y.in', 'a.result>y.in', 'a.result>b.value', 'a.result>b.other']);
    // The source finally has its port: it must not take the input back.
    graph.getNode('x')!.out('out');
    graph.restoreConnections();
    expect(b.inputs[0].connections[0].from.nodeId).toBe('a');
  });

  it('when a bound wire is deleted or replaced', async () => {
    const graph = load(doc([good('a'), good('b'), good('c')], [[['a', 0, 'result'], ['c', 0, 'value']], [['a', 0, 'result'], ['c', 1, 'other']]]));
    await settle(graph);
    graph.connect(graph.getNode('b')!.outputs[0], graph.getNode('c')!.inputs[0]);
    graph.disconnect(graph.getNode('c')!.inputs[1].connections[0].id);
    graph.restoreConnections();
    expect(wireKeys(save(graph).connections)).toEqual(['b.result>c.value']);
  });

  it('when its pin is turned back into a parameter', () => {
    const graph = load(doc(
      [broken('x'), good('b', { params: [{ name: 'pin', value: 1, promoted: true }], inputs: [{ name: 'pin', defaultValue: 1 }] })],
      [[['x', 0, 'out'], ['b', 0, 'pin']]],
    ));
    graph.getNode('b')!.setParameterPromoted('pin', false);
    const saved = save(graph);
    expect(saved.connections ?? []).toEqual([]);
    expect(JSON.stringify(nodeIn(saved, 'b').inputs ?? [])).not.toContain('pin');
    expect(nodeIn(saved, 'b').params?.[0]?.promoted ?? false).toBe(false);
    // Its value is kept: the module that would declare a default never ran.
    graph.getNode('b')!.setParameterPromoted('pin', true);
    expect(save(graph).connections ?? []).toEqual([]);
  });

  it('when the Subnet port it meets is deleted', () => {
    const graph = load(doc(
      [
        broken('x'), broken('y'),
        { id: 'box', module: 'cascade.core.Subnet', position: [0, 0] },
        { id: 'in0', module: 'cascade.core.Input', position: [0, 0], parent: 'box', props: { inputIndex: 0 } },
        { id: 'in1', module: 'cascade.core.Input', position: [0, 0], parent: 'box', props: { inputIndex: 1 } },
        { id: 'out0', module: 'cascade.core.Output', position: [0, 0], parent: 'box', props: { outputIndex: 0 } },
      ],
      [[['x', 0, 'out'], ['box', 0, 'input_0']], [['x', 0, 'out'], ['box', 1, 'input_1']], [['box', 0, 'output_0'], ['y', 0, 'in']]],
    ));
    graph.removeNode('in1');
    expect(wireKeys(save(graph).connections)).toEqual(['x.out>box.input_0', 'box.output_0>y.in']);
    graph.removeNode('out0');
    expect(wireKeys(save(graph).connections)).toEqual(['x.out>box.input_0']);
  });
});

it('a saved snapshot shares no waiting wire with the live graph', () => {
  const graph = load(doc([broken('x'), good('b')], [[['x', 0, 'out'], ['b', 0, 'value']]]));
  const snapshot = graph.toJSON();
  graph.renameElement('x', 'z');
  expect(wireKeys(snapshot.connections)).toEqual(['x.out>b.value']);
});

// App.svelte is not mounted here: this reads the order in its source.
it('an undo marks the document unsaved before it waits for anything', () => {
  const app = readFileSync(new URL('../src/App.svelte', import.meta.url), 'utf8');
  const start = app.indexOf('async function restoreFromSnapshot(');
  const beforeFirstAwait = app.slice(start, app.indexOf('await ', start));
  expect(beforeFirstAwait).toContain('hasUnsavedChanges = true;');
});
