/**
 * Who runs a node that is inside a loop box.
 *
 * A Feedback or For Each box runs its contents many times per cook, so Studio
 * never cooks them on their own: the outermost box owns everything inside it
 * and cooks as one unit. Everything that schedules, orders or invalidates asks
 * here. Membership is by parent today; a second kind of loop adds its rule to
 * `loopAbove` and nowhere else.
 */
import type { Connection } from '../types/node.types.js';
import type { NodeLookup } from './graphHost.js';

/** What this file needs of a node. Structural, so Node can import it without a cycle. */
interface BoxNode<N> {
  readonly id: string;
  readonly declaredContainer: string | null;
  readonly parent: N | null;
  readonly inputs: readonly { readonly connections: readonly Connection[] }[];
  readonly outputs: readonly { readonly connections: readonly Connection[] }[];
  children(): N[];
}

function isLoopBox<N extends BoxNode<N>>(node: N): boolean {
  return node.declaredContainer === 'feedback' || node.declaredContainer === 'foreach';
}

/** The nearest loop box around `node`, not `node` itself. */
export function loopAbove<N extends BoxNode<N>>(node: N): N | null {
  for (let above: N | null = node.parent; above; above = above.parent) if (isLoopBox(above)) return above;
  return null;
}

/** The outermost loop box around `node`, which cooks it. Null for a node that cooks itself. */
export function loopOwner<N extends BoxNode<N>>(node: N): N | null {
  let owner: N | null = null;
  for (let above: N | null = loopAbove(node); above; above = loopAbove(above)) owner = above;
  return owner;
}

/** Every node inside a loop box at any depth, or nothing for any other node. Notes and frames do not cook. */
export function loopMembers<N extends BoxNode<N>>(box: N): N[] {
  if (!isLoopBox(box)) return [];
  const members: N[] = [];
  const collect = (node: N): void => {
    for (const child of node.children()) {
      if ('isAnnotation' in child) continue;
      members.push(child);
      collect(child);
    }
  };
  collect(box);
  return members;
}

/** The loop boxes around `node`, outermost first, then `node`. */
function lineage<N extends BoxNode<N>>(node: N): N[] {
  const line = [node];
  for (let above: N | null = loopAbove(node); above; above = loopAbove(above)) line.unshift(above);
  return line;
}

/**
 * The two nodes a wire puts in order: the ends themselves, or the loop boxes
 * that stand for them where the wire crosses into or out of a box. Both ends of
 * the result are in the same box (or in none). A box wired to its own contents
 * comes back as the box twice, which is a cycle.
 */
export function orderedEnds<N extends BoxNode<N>>(from: N, to: N): readonly [N, N] {
  const source = lineage(from);
  const target = lineage(to);
  let shared = 0;
  while (shared < source.length && shared < target.length && source[shared] === target[shared]) shared += 1;
  if (shared === source.length || shared === target.length) return [source[shared - 1], source[shared - 1]];
  return [source[shared], target[shared]];
}

/** The For Each a wire would leave, innermost first: outside one, only its merged result exists. */
export function forEachLeft<N extends BoxNode<N>>(from: N, to: N): N | null {
  const around = lineage(to);
  for (let above: N | null = loopAbove(from); above; above = loopAbove(above)) {
    if (above.declaredContainer === 'foreach' && (above === to || !around.includes(above))) return above;
  }
  return null;
}

/** The nodes ordered directly before or after `node`, counting its contents' wires as its own. */
export function orderedNeighbours<N extends BoxNode<N>>(
  graph: NodeLookup<N>,
  node: N,
  direction: 'upstream' | 'downstream',
): N[] {
  const found: N[] = [];
  for (const end of [node, ...loopMembers(node)]) {
    for (const port of direction === 'upstream' ? end.inputs : end.outputs) {
      for (const connection of port.connections) {
        const other = graph.getNode(direction === 'upstream' ? connection.from.nodeId : connection.to.nodeId);
        if (!other) continue;
        const [from, to] = direction === 'upstream' ? orderedEnds(other, end) : orderedEnds(end, other);
        if ((direction === 'upstream' ? to : from) === node) found.push(direction === 'upstream' ? from : to);
      }
    }
  }
  return found;
}

/**
 * What a loop box's cook hands back: the values its contents ended on, by
 * output name. `Node.execute` publishes them with the box's own outputs, so a
 * cook that was superseded publishes neither.
 */
export class LoopCook<N = unknown> {
  constructor(
    readonly members: ReadonlyMap<N, Readonly<Record<string, unknown>>>,
    /** Runs once the values are on the nodes, or were dropped. */
    readonly dispose: () => void = () => {},
  ) {}
}

/** A loop box failed because of one node inside it, which is where the error belongs. */
export class LoopMemberError extends Error {
  constructor(readonly member: { readonly id: string }, readonly reason: Error) {
    super(`${member.id}: ${reason.message}`);
    this.name = 'LoopMemberError';
  }
}
