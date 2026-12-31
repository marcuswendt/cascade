/**
 * Who runs a node that is inside a loop box.
 *
 * A Feedback or For Each box runs its contents many times per cook, so Studio
 * never cooks them on their own: the outermost box owns everything inside it
 * and cooks as one unit. A Loop, its Loop Pieces and what they feed, up to the
 * Loop End, are a box drawn with wires: the Loop End is the box. Everything
 * that schedules, orders or invalidates asks here. A box holds its children; a
 * Loop End holds what `readBlocks` found, which the graph keeps up to date.
 */
import { LOOP_END_MODULE, LOOP_START_MODULE, readLoops } from '../../packages/runtime/src/loopLayout.js';
import type { Connection } from '../types/node.types.js';
import type { LoopBlocks, NodeLookup } from './graphHost.js';
import type { LoopView } from './loopViewStore.js';
import { CookNotices } from './nodeNotices.js';

/** What this file needs of a node. Structural, so Node can import it without a cycle. */
interface BoxNode<N> {
  readonly id: string;
  readonly type: string;
  /** Its graph's blocks. */
  readonly loopBlocks: LoopBlocks<N> | null;
  readonly declaredContainer: string | null;
  readonly parent: N | null;
  readonly inputs: readonly { readonly id: string; readonly name: string; readonly connections: readonly Connection[] }[];
  readonly outputs: readonly { readonly connections: readonly Connection[] }[];
  children(): N[];
}

function isLoopBox<N extends BoxNode<N>>(node: N): boolean {
  return node.declaredContainer === 'feedback' || node.declaredContainer === 'foreach';
}

function moduleOf<N extends BoxNode<N>>(node: N): string {
  return (node as { modulePath?: string }).modulePath ?? `cascade.core.${node.type}`;
}

/** The blocks `wires` make of a graph's nodes. Null when it has no Loop and no Loop End. */
export function readBlocks<N extends BoxNode<N>>(
  graph: NodeLookup<N>,
  wires: readonly Pick<Connection, 'from' | 'to' | 'type'>[] = graph.connections,
): LoopBlocks<N> | null {
  const all = graph.nodes;
  const makesBlock = (node: N): boolean => [LOOP_START_MODULE, LOOP_END_MODULE].includes(moduleOf(node));
  if (!all.some(makesBlock)) return null;
  const nodes = all.map(node => ({ id: node.id, moduleId: moduleOf(node), node, ...(node.parent ? { parent: node.parent.id } : {}) }));
  const { byId, owner, ends, faults } = readLoops(nodes, wires.map(({ from, to, type }) => ({
    kind: type === 'trigger' ? type : 'data',
    source: from,
    target: { nodeId: to.nodeId, inputName: graph.getNode(to.nodeId)?.inputs.find(port => port.id === to.portId)?.name ?? '' },
  })));
  const end = new Map<N, N>();
  const bodies = new Map<N, N[]>([...ends.values()].map(id => [byId.get(id)!.node, []]));
  for (const { id, node } of nodes) {
    const holder = byId.get(owner.get(id) ?? '')?.node;
    const body = holder && bodies.get(holder);
    if (!body) continue;
    end.set(node, holder);
    body.push(node);
  }
  const told = new Map<N, string>();
  for (const { nodeId, message, also } of faults) for (const id of [nodeId, also]) {
    const node = id && byId.get(id)?.node;
    if (node && !told.has(node)) told.set(node, message);
  }
  return { end, bodies, faults: told };
}

/** What to cook again when the wiring went from `before` to `after`: each node that changed hands, and the Loop End it left. */
export function changedHands<N extends BoxNode<N>>(before: LoopBlocks<N> | null, after: LoopBlocks<N> | null): Set<N> {
  const changed = new Set<N>();
  const add = (node: N): void => {
    changed.add(node);
    for (const child of node.children()) if (!('isAnnotation' in child)) add(child);
  };
  for (const node of new Set([...before?.end.keys() ?? [], ...after?.end.keys() ?? []])) {
    const left = before?.end.get(node);
    if (left === after?.end.get(node)) continue;
    add(node);
    if (left) changed.add(left);
  }
  for (const node of new Set([...before?.faults.keys() ?? [], ...after?.faults.keys() ?? []])) {
    if (before?.faults.get(node) !== after?.faults.get(node)) changed.add(node);
  }
  return changed;
}

/** The nearest loop box or Loop End around `node`, not `node` itself. */
export function loopAbove<N extends BoxNode<N>>(node: N, blocks = node.loopBlocks): N | null {
  for (let at: N | null = node; at; at = at.parent) {
    const end = blocks?.end.get(at);
    if (end) return end;
    if (at.parent && isLoopBox(at.parent)) return at.parent;
  }
  return null;
}

/** A loop box, or the Loop End of a block that can run. */
export function isLoop<N extends BoxNode<N>>(node: N, blocks = node.loopBlocks): boolean {
  return isLoopBox(node) || !!blocks?.bodies.has(node);
}

/** The outermost loop box around `node`, which cooks it. Null for a node that cooks itself. */
export function loopOwner<N extends BoxNode<N>>(node: N): N | null {
  let owner: N | null = null;
  for (let above: N | null = loopAbove(node); above; above = loopAbove(above)) owner = above;
  return owner;
}

/** Every node inside a loop box or block at any depth, or nothing for any other node. Notes and frames do not cook. */
export function loopMembers<N extends BoxNode<N>>(box: N, blocks = box.loopBlocks): N[] {
  if (!isLoop(box, blocks)) return [];
  const members = new Set<N>();
  const collect = (node: N): void => {
    for (const child of [...node.children(), ...blocks?.bodies.get(node) ?? []]) {
      if ('isAnnotation' in child || members.has(child)) continue;
      members.add(child);
      collect(child);
    }
  };
  collect(box);
  return [...members];
}

/** The loop boxes around `node`, outermost first, then `node`. */
function lineage<N extends BoxNode<N>>(node: N, blocks = node.loopBlocks): N[] {
  const line = [node];
  for (let above = loopAbove(node, blocks); above; above = loopAbove(above, blocks)) line.unshift(above);
  return line;
}

/**
 * The two nodes a wire puts in order: the ends themselves, or the loop boxes
 * that stand for them where the wire crosses into or out of a box. Both ends of
 * the result are in the same box (or in none). A box wired to its own contents
 * comes back as the box twice, which is a cycle. Null for a wire from a block
 * to its own Loop End, which is how the block hands over its result.
 */
export function orderedEnds<N extends BoxNode<N>>(from: N, to: N, blocks = from.loopBlocks): readonly [N, N] | null {
  const source = lineage(from, blocks);
  const target = lineage(to, blocks);
  let shared = 0;
  while (shared < source.length && shared < target.length && source[shared] === target[shared]) shared += 1;
  if (shared === target.length && shared < source.length && blocks?.bodies.has(to)) return null;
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
  blocks = node.loopBlocks,
): N[] {
  const found: N[] = [];
  for (const end of [node, ...loopMembers(node, blocks)]) {
    for (const port of direction === 'upstream' ? end.inputs : end.outputs) {
      for (const connection of port.connections) {
        const other = graph.getNode(direction === 'upstream' ? connection.from.nodeId : connection.to.nodeId);
        if (!other) continue;
        const ends = direction === 'upstream' ? orderedEnds(other, end, blocks) : orderedEnds(end, other, blocks);
        if (!ends) continue;
        const [from, to] = ends;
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
export class LoopCook<N = unknown> extends CookNotices<N> {
  constructor(
    readonly members: ReadonlyMap<N, Readonly<Record<string, unknown>>>,
    /** Runs once the values are on the nodes, or were dropped. */
    readonly dispose: () => void = () => {},
    /** Runs once the values are on the nodes: what a person looks at changes with them. */
    readonly published: (counts?: LoopView<N>['last']) => void = () => {},
    notices: ReadonlyMap<N, ReadonlySet<string>> = new Map(),
  ) {
    super(notices);
  }
}

/** A loop box failed because of one node inside it, which is where the error belongs. */
export class LoopMemberError extends Error {
  constructor(readonly member: { readonly id: string }, readonly reason: Error) {
    super(`${member.id}: ${reason.message}`);
    this.name = 'LoopMemberError';
  }
}

/** Stops the cook of a node whose block cannot run, or of a loop with such a block inside it. */
export function throwLoopFault<N extends BoxNode<N>>(node: N): void {
  const faults = node.loopBlocks?.faults;
  if (!faults?.size) return;
  for (const at of [node, ...loopMembers(node)]) {
    const message = faults.get(at);
    if (message) throw at === node ? new Error(message) : new LoopMemberError(at, new Error(message));
  }
}
