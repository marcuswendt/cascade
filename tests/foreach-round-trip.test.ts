/** Opening and saving a graph in Studio keeps a For Each's contents nested and wired. Studio does not run them yet. */
import { beforeAll, expect, it } from 'vitest';

import { connectDroppedWire } from '../packages/canvas/src/canvas/connectionDrop';
import { coreNodeClasses } from '../src/nodes/core/classes';
import { Graph } from '../src/nodes/Graph';
import { registerNodeClasses } from '../src/utils/nodeTypeUtils';

beforeAll(async () => {
  registerNodeClasses('core', coreNodeClasses);
  await import('../src/nodes/core/definitions');
  await import('../src/nodes/geo');
});

const authored = () => ({
  version: '0.2',
  nodes: [
    { id: 'box', module: 'cascade.geo.Box', position: [0, 0] },
    { id: 'each', module: 'cascade.geo.ForEach', position: [100, 200], props: { pieces: 'primitive' } },
    { id: 'piece', module: 'cascade.geo.Piece', parent: 'each', position: [10, 20] },
    { id: 'loop', module: 'cascade.core.Feedback', parent: 'each', position: [10, 120] },
    { id: 'prev', module: 'cascade.core.Previous', parent: 'loop', position: [0, 0] },
    { id: 'step', module: 'cascade.core.Output', parent: 'loop', position: [0, 90], props: { outputIndex: 0 } },
    { id: 'out', module: 'cascade.core.Output', parent: 'each', position: [10, 220], props: { outputIndex: 0 } },
    { id: 'after', module: 'cascade.geo.Transform', position: [100, 400] },
  ],
  connections: [
    [['box', 0, 'geometry'], ['each', 0, 'geometry']],
    [['piece', 0, 'geometry'], ['loop', 0, 'initial']],
    [['prev', 0, 'value'], ['step', 0, 'input']],
    [['loop', 0, 'result'], ['out', 0, 'input']],
    [['each', 0, 'geometry'], ['after', 0, 'geometry']],
  ],
});
const parentsOf = (json: any) => Object.fromEntries(json.nodes.map((node: any) => [node.id, node.parent]));
const wiresOf = (json: any) => json.connections.map(([from, to]: any) => `${from[0]}.${from[2]} -> ${to[0]}.${to[2]}`).sort();

it('keeps nesting, wiring and settings through load and save, twice', () => {
  const once = Graph.fromJSON(authored()).toJSON();
  const twice = Graph.fromJSON(JSON.parse(JSON.stringify(once))).toJSON();
  for (const saved of [once, twice] as any[]) {
    expect(parentsOf(saved)).toEqual(parentsOf(authored()));
    expect(wiresOf(saved)).toEqual(wiresOf(authored()));
    expect(saved.nodes.find((node: any) => node.id === 'each')).toMatchObject({ module: 'cascade.geo.ForEach', position: [100, 200], props: { pieces: 'primitive' } });
    expect(saved.nodes.find((node: any) => node.id === 'piece').position).toEqual([10, 20]);
  }
});

it('takes a dropped wire on its own port, without an Input added inside', () => {
  const graph = Graph.fromJSON({ ...authored(), connections: [] });
  const each = graph.getNode('each')!;
  const before = each.children().length;
  connectDroppedWire(graph as never, each, graph.getNode('box')!.outputs[0], each.inputs.find(port => port.name === 'geometry'),
    (parent, child) => { graph.reparentElement(child as never, parent as never); });
  expect(each.children()).toHaveLength(before);
  expect(graph.connections).toHaveLength(1);
});
