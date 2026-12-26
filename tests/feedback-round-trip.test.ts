/**
 * Opening and saving a graph in Studio keeps a Feedback loop intact.
 *
 * Studio does not run the loop, but it must not break it either: the contents
 * used to land at the top level on load and were saved without `parent`.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { connectDroppedWire } from '../packages/canvas/src/canvas/connectionDrop';
import { coreNodeClasses } from '../src/nodes/core/classes';
import { Graph } from '../src/nodes/Graph';
import { registerNodeClasses } from '../src/utils/nodeTypeUtils';

beforeAll(async () => {
  registerNodeClasses('core', coreNodeClasses);
  await import('../src/nodes/core/definitions');
});

const loopDocument = () => ({
  version: '0.2',
  nodes: [
    { id: 'seed', module: 'cascade.core.Time', position: [0, 0] },
    { id: 'loop', module: 'cascade.core.Feedback', position: [100, 200], inputs: { steps: 3 }, props: { history: 3 } },
    { id: 'prev', module: 'cascade.core.Previous', parent: 'loop', position: [10, 20] },
    { id: 'group', module: 'cascade.core.Subnet', parent: 'loop', position: [10, 120] },
    { id: 'group-in', module: 'cascade.core.Input', parent: 'group', position: [0, 0], props: { inputIndex: 0 } },
    { id: 'group-out', module: 'cascade.core.Output', parent: 'group', position: [0, 90], props: { outputIndex: 0 } },
    { id: 'out', module: 'cascade.core.Output', parent: 'loop', position: [10, 220], props: { outputIndex: 0 } },
    { id: 'after', module: 'cascade.core.Previous', position: [100, 400] },
  ],
  annotations: [{ id: 'note', type: 'text', parent: 'loop', position: [80, 20], content: 'one step' }],
  connections: [
    [['seed', 0, 'frame'], ['loop', 0, 'initial']],
    [['prev', 0, 'value'], ['group', 0, 'input_0']],
    [['group-in', 0, 'output'], ['group-out', 0, 'input']],
    [['group', 0, 'output_0'], ['out', 0, 'input']],
    [['loop', 0, 'result'], ['after', 0, 'initial']],
  ],
});

const parentsOf = (json: any) =>
  Object.fromEntries([...json.nodes, ...json.annotations].map((element: any) => [element.id, element.parent]));
const wiresOf = (json: any) =>
  json.connections.map(([from, to]: any) => `${from[0]}.${from[2]} -> ${to[0]}.${to[2]}`).sort();

describe('a Feedback loop in Studio', () => {
  it('keeps its nesting and wiring through load and save, twice', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const authored = loopDocument();
    const once = Graph.fromJSON(loopDocument()).toJSON();
    const twice = Graph.fromJSON(JSON.parse(JSON.stringify(once))).toJSON();

    for (const saved of [once, twice]) {
      expect(parentsOf(saved)).toEqual(parentsOf(authored));
      expect(wiresOf(saved)).toEqual(wiresOf(authored));
      const loop = saved.nodes.find((node: any) => node.id === 'loop');
      expect(loop).toMatchObject({ module: 'cascade.core.Feedback', position: [100, 200] });
      expect(saved.nodes.find((node: any) => node.id === 'prev').position).toEqual([10, 20]);
    }
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('Parent link'));
    warn.mockRestore();
  });

  it('takes a dropped wire on its own ports, without an Input added inside', () => {
    const graph = Graph.fromJSON({ ...loopDocument(), connections: [] });
    const loop = graph.getNode('loop')!;
    const before = loop.children().length;
    connectDroppedWire(
      graph as never, loop, graph.getNode('seed')!.outputs[0],
      loop.inputs.find(port => port.name === 'steps'),
      (parent, child) => { graph.reparentElement(child as never, parent as never); },
    );
    expect(loop.children()).toHaveLength(before);
    expect(graph.connections).toHaveLength(1);
  });
});
