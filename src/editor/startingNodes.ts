/**
 * What a new node on Studio's canvas brings with it: a For Each its Piece and
 * Output, a Feedback its Previous and Output, a Loop its Loop Piece and Loop
 * End, wired. The lists are the CLI's (`startingContents`). The canvas calls
 * this inside the add's own undo step.
 */
import type { Graph } from '@/nodes/Graph';
import type { Node } from '@/nodes/Node';
import { ADDED, startingCompanions, startingContents, type StartingContents } from '../../packages/runtime/src/edit/startingContents.js';

/** Nodes closer than this overlap, counting the name beside each. */
const CLEAR = { x: 150, y: 70 };
/** The canvas's own row (`placeNewNode`), and a column that clears a Loop Piece's name. */
const SPACING = { x: 150, y: 90 };

export function addStartingNodes(graph: Graph, added: Node, moduleId: string): void {
  const beside = startingCompanions(moduleId, SPACING);
  if (beside) {
    const others = graph.nodes.filter(node => node !== added && node.parent === added.parent);
    const xs = [0, ...beside.nodes.map(({ position }) => position.x)];
    const ys = [0, ...beside.nodes.map(({ position }) => position.y)];
    // The group's whole box, so no other node ends up between its nodes.
    const taken = (down: number) => others.some(({ position }) => {
      const x = position.x - added.position.x;
      const y = position.y - added.position.y - down;
      return x > Math.min(...xs) - CLEAR.x && x < Math.max(...xs) + CLEAR.x
        && y > Math.min(...ys) - CLEAR.y && y < Math.max(...ys) + CLEAR.y;
    });
    let down = 0;
    while (down < 64 * SPACING.y && taken(down)) down += SPACING.y;
    if (down) added.position = { x: added.position.x, y: added.position.y + down };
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
