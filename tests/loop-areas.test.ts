/** The area Studio draws behind an open loop: which nodes, how nested ones stack, and its outline. */
import { describe, expect, it } from 'vitest';

import { loopAreas, outline } from '@/editor/loopAreas';
import { addStartingNodes } from '@/editor/startingNodes';
import type { Graph } from '@/nodes/Graph';
import { open, useStudioLibraries } from './studioLoopGraphs.js';

const LOOP = 'cascade.geo.Loop';
function addLoop(graph: Graph): string {
  const node = graph.addNode(LOOP, { x: 0, y: 0 });
  addStartingNodes(graph, node, LOOP);
  return node.id;
}
const wire = (graph: Graph, from: string, to: string) =>
  graph.connect(graph.getNode(from)!.outputs[0], graph.getNode(to)!.inputs.find(port => port.name === 'geometry'));
const drawn = (graph: Graph) =>
  loopAreas(graph.loopBlocks).map(({ end, nodes, level }) => ({ end: end.id, level, nodes: nodes.map(({ id }) => id).sort() }));

describe('the area behind an open loop', () => {
  useStudioLibraries();

  it('covers the loop and what is between, puts a nested loop on top, and goes when the wiring breaks', async () => {
    const graph = await open([{ id: 'grid', module: 'cascade.geo.Grid' }], []);
    expect(drawn(graph)).toEqual([]);
    const outer = addLoop(graph);
    const inner = addLoop(graph);
    wire(graph, 'grid', outer);
    wire(graph, `${outer}-piece`, inner);
    wire(graph, `${inner}-end`, `${outer}-end`);
    const names = (id: string) => [id, `${id}-end`, `${id}-piece`];
    expect(drawn(graph)).toEqual([
      { end: `${outer}-end`, level: 2, nodes: [...names(outer), ...names(inner)].sort() },
      { end: `${inner}-end`, level: 1, nodes: names(inner) },
    ]);

    const pairing = graph.connections.find(({ from, to }) => from.nodeId === inner && to.nodeId === `${inner}-end`)!;
    graph.disconnect(pairing.id);
    expect(drawn(graph).map(({ end }) => end)).not.toContain(`${inner}-end`);
  });

  it('is the convex outline of the boxes', () => {
    expect(outline([])).toBe('');
    expect(outline([{ x: 0, y: 0, width: 10, height: 10 }, { x: 20, y: 0, width: 10, height: 10 }])).toBe('M0 0L30 0L30 10L0 10Z');
  });
});
