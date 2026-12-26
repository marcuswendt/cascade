/** What Studio adds with a For Each, a Feedback and a Loop: the nodes, their wires, and a graph that cooks. */
import { describe, expect, it } from 'vitest';

import { addStartingNodes } from '@/editor/startingNodes';
import { Graph } from '@/nodes/Graph';
import { cook, open, output, unsettled, useStudioLibraries } from './studioLoopGraphs.js';

/** A Grid, and the new node added and then wired to it, as the canvas does with a selected node. */
async function add(module: string, input: string) {
  const graph = await open([{ id: 'grid', module: 'cascade.geo.Grid' }], []);
  const node = graph.addNode(module, { x: 0, y: 90 });
  addStartingNodes(graph, node, module);
  graph.connect(graph.getNode('grid')!.outputs[0], node.inputs.find(port => port.name === input));
  await cook(graph);
  return { graph, node };
}
const wires = (graph: Graph) => graph.connections.map(({ from, to }) => `${from.nodeId} -> ${to.nodeId}`);

describe('what a new node brings with it in Studio', () => {
  useStudioLibraries();

  it.each([
    ['cascade.geo.ForEach', 'geometry', 'geometry', 'piece'],
    ['cascade.core.Feedback', 'initial', 'result', 'previous'],
  ])('%s holds its start and Output, wired, and passes its input on', async (module, input, result, start) => {
    const { graph, node } = await add(module, input);
    expect(node.children().map(({ id }) => id)).toEqual([`${node.id}-${start}`, `${node.id}-out`]);
    expect(wires(graph)).toContain(`${node.id}-${start} -> ${node.id}-out`);
    expect(unsettled(graph)).toEqual([]);
    expect(output(graph, node.id, result)).toBeTruthy();
  });

  it('a Loop comes with its Loop Piece and Loop End, paired, clear of the other nodes, and survives a save', async () => {
    const { graph, node } = await add('cascade.geo.Loop', 'geometry');
    const [piece, end] = [`${node.id}-piece`, `${node.id}-end`];
    expect(wires(graph)).toEqual(expect.arrayContaining([`${node.id} -> ${piece}`, `${piece} -> ${end}`, `${node.id} -> ${end}`]));
    expect(graph.loopBlocks!.faults.size).toBe(0);
    expect(graph.loopBlocks!.bodies.get(graph.getNode(end)!)!.length).toBeGreaterThan(0);
    expect(unsettled(graph)).toEqual([]);
    expect(output(graph, end, 'geometry')).toBeTruthy();

    const second = graph.addNode('cascade.geo.Loop', { x: 0, y: 90 });
    addStartingNodes(graph, second, 'cascade.geo.Loop');
    // The first is a small group with a free row for a body node; the second goes below it, whole.
    const from = (loop: string, id: string) => {
      const [a, b] = [graph.getNode(loop)!.position, graph.getNode(id)!.position];
      return [b.x - a.x, b.y - a.y];
    };
    expect([from(node.id, piece), from(node.id, end)]).toEqual([[-150, 90], [0, 270]]);
    expect([from(second.id, `${second.id}-piece`), from(second.id, `${second.id}-end`)]).toEqual([[-150, 90], [0, 270]]);
    expect(from(end, second.id)).toEqual([0, 90]);
    expect((graph.toJSON() as { nodes: unknown[] }).nodes).toHaveLength(7);
  });
});
