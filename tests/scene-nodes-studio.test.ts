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
      { id: 'scene', module: 'cascade.scene.Scene', position: [0, 100], source: 'stdlib' },
    ],
    connections: [[['light', 0, 'light'], ['scene', 0, 'inputs']]],
  } as never);
  graph.restoreConnections();
  expect(graph.nodes.map((node) => node.id).sort()).toEqual(['light', 'scene']);
  expect(graph.connections).toHaveLength(1);
  expect(sceneLibrary.categories[0]!.nodes.map(({ type }) => type)).toEqual(sceneNodeRegistrations.map(({ moduleId }) => moduleId));
});
