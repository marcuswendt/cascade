import { expect, it } from 'vitest';
import { Graph } from '@/nodes/Graph';
import { sceneLibrary } from '@/nodes/scene';
import { sceneNodeRegistrations } from '../packages/runtime/src/builtins/scene/index';

it('Studio opens a graph with a Light wired into a Scene, and offers both in its menu', () => {
  const graph = Graph.fromJSON({
    version: '0.2',
    metadata: { name: 'lit' },
    nodes: [
      { id: 'light', module: 'cascade.scene.Light', position: [0, 0], source: 'stdlib', props: { type: 'distant' } },
      { id: 'other', module: 'cascade.scene.Light', position: [100, 0], source: 'stdlib' },
      { id: 'third', module: 'cascade.scene.Light', position: [200, 0], source: 'stdlib' },
      { id: 'scene', module: 'cascade.scene.Scene', position: [0, 100], source: 'stdlib' },
    ],
    connections: [
      [['light', 0, 'light'], ['scene', 0, 'inputs']],
      [['other', 0, 'light'], ['scene', 0, 'inputs']],
      [['third', 0, 'light'], ['scene', 2, 'input_2']],
    ],
  } as never);
  graph.restoreConnections();
  expect(graph.nodes.map((node) => node.id).sort()).toEqual(['light', 'other', 'scene', 'third']);
  expect(graph.connections.map((wire) => `${wire.from.nodeId}>${graph.nodes.find((node) => node.id === 'scene')!.inputs.find((port) => port.id === wire.to.portId)!.name}`))
    .toEqual(['light>input_0', 'other>input_1', 'third>input_2']);
  expect(sceneLibrary.categories[0]!.nodes.map(({ type }) => type)).toEqual(sceneNodeRegistrations.map(({ moduleId }) => moduleId));
});
