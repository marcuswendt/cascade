/**
 * What a new node on Studio's canvas brings with it: a For Each its Piece and
 * Output, a Feedback its Previous and Output, a Loop its Loop Piece and Loop
 * End, wired. The lists are the CLI's (`startingContents`). The canvas calls
 * this inside the add's own undo step.
 */
import type { Graph } from '@/nodes/Graph';
import type { Node } from '@/nodes/Node';
import { ADDED, startingCompanions, startingContents, type StartingContents } from '../../packages/runtime/src/edit/startingContents.js';

/** Room a node needs beside another, as in the CLI's layout. */
const CLEAR = { x: 210, y: 120 };

export function addStartingNodes(graph: Graph, added: Node, moduleId: string): void {
  const beside = startingCompanions(moduleId);
  if (beside) {
    const others = graph.nodes.filter(node => node !== added && node.parent === added.parent);
    const taken = (shift: number) => beside.nodes.some(({ position }) => others.some(({ position: at }) =>
      Math.abs(at.x - added.position.x - shift - position.x) < CLEAR.x
      && Math.abs(at.y - added.position.y - position.y) < CLEAR.y));
    let shift = 0;
    while (shift < 40 * CLEAR.x && taken(shift)) shift += CLEAR.x;
    if (shift) added.position = { x: added.position.x + shift, y: added.position.y };
    put(graph, added, beside, added.parent, added.position);
  }
  const contents = startingContents(moduleId);
  if (contents) put(graph, added, contents, added, { x: 0, y: 0 });
}

function put(graph: Graph, added: Node, { nodes, wires }: StartingContents, parent: Node | null, from: { x: number; y: number }): void {
  const placed = new Map([[ADDED, added]]);
  for (const { suffix, module, position, props } of nodes) {
    const node = graph.addNode(module, { x: from.x + position.x, y: from.y + position.y });
    const id = `${added.id}-${suffix}`;
    if (!graph.renameElement(node.id, id)) graph.renameElement(node.id, graph.generateUniqueNodeId(id));
    if (parent) graph.reparentElement(node, parent);
    for (const [name, value] of Object.entries(props ?? {})) node.updateProp(name, value);
    placed.set(suffix, node);
  }
  for (const { from: source, to } of wires) {
    graph.connect(
      placed.get(source.suffix)!.outputs.find(port => port.name === source.port),
      placed.get(to.suffix)!.inputs.find(port => port.name === to.port),
    );
  }
}
