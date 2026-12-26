/**
 * Which loop owns each node, worked out from parents and wires alone. Both
 * hosts use it: the runtime refuses a graph with a fault, and Studio shows the
 * fault on its node. No imports, so it costs Studio's first paint only itself.
 */

/** What the rules read of a node. */
export interface LoopNode {
  readonly id: string;
  readonly moduleId: string;
  readonly parent?: string;
}

export interface LoopWire {
  readonly kind: string;
  readonly source: { readonly nodeId: string };
  readonly target: { readonly nodeId: string; readonly inputName: string };
}

/** A block that cannot run, and the node to say so on. */
export interface LoopFault {
  readonly nodeId: string;
  readonly code: string;
  readonly message: string;
  /** The other Loop End the message is about, which cannot run either. */
  readonly also?: string;
}

/** The open-canvas loop nodes. A block is a Loop, the Loop Pieces wired from it, and the Loop End wired back to it. */
export const LOOP_START_MODULE = "cascade.geo.Loop";
export const LOOP_PIECE_MODULE = "cascade.geo.LoopPiece";
export const LOOP_END_MODULE = "cascade.geo.LoopEnd";

/**
 * Who directly owns each node's cooking, for one graph. A box's children are
 * owned by the box. A block's body (its Loop, its Loop Pieces, and everything
 * downstream of them up to its Loop End) is owned by its Loop End. Wires alone
 * pair a Loop End with its Loop, so nothing is stored and copy, paste and rename
 * need nothing special.
 */
export interface LoopLayout<N = LoopNode> {
  readonly byId: ReadonlyMap<string, N>;
  /** The innermost of the block holding the node and its parent. */
  readonly owner: ReadonlyMap<string, string>;
  /** Each Loop's own Loop End. */
  readonly ends: ReadonlyMap<string, string>;
}

/**
 * Builds the ownership layout. A block that cannot run is left out of it, so its
 * nodes belong to whatever is around them, and is reported in `faults` in the
 * order the rules are checked.
 */
export function readLoops<N extends LoopNode>(
  nodes: readonly N[],
  connections: readonly LoopWire[],
): LoopLayout<N> & { readonly faults: readonly LoopFault[] } {
  const faults: LoopFault[] = [];
  const fault = (nodeId: string, code: string, message: string, also?: string): void => { faults.push({ nodeId, code, message, also }); };
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const starts = new Map<string, string>(); // Loop End id -> its Loop id
  for (const node of nodes) {
    if (node.moduleId !== LOOP_END_MODULE) continue;
    const wire = connections.find(
      (connection) =>
        connection.kind === "data" &&
        connection.target.nodeId === node.id &&
        connection.target.inputName === "loop",
    );
    const start = wire ? byId.get(wire.source.nodeId) : undefined;
    if (!start || start.moduleId !== LOOP_START_MODULE) {
      fault(node.id, "runtime/loop-unpaired", `Loop End ${node.id} has no Loop wired into its loop input, so it does not know which block it ends.`);
      continue;
    }
    starts.set(node.id, start.id);
  }
  const ends = new Map<string, string>(); // Loop id -> its Loop End id
  const doubled = new Set<string>();
  for (const [end, start] of starts) {
    if (ends.has(start)) {
      doubled.add(start);
      fault(end, "runtime/loop-two-ends", `Loop ${start} has two Loop Ends, ${ends.get(start)} and ${end}. A block has one.`, ends.get(start));
    } else ends.set(start, end);
  }
  for (const node of nodes)
    if (node.moduleId === LOOP_START_MODULE && !ends.has(node.id))
      fault(node.id, "runtime/loop-no-end", `Loop ${node.id} has no Loop End wired to it, so its block never finishes.`);

  // Neither End can be told to be the right one.
  for (const start of doubled) ends.delete(start);

  const link = (map: Map<string, string[]>, from: string, to: string) => {
    const list = map.get(from);
    if (list) list.push(to);
    else map.set(from, [to]);
  };
  const successors = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  for (const connection of connections)
    if (connection.kind === "data") link(successors, connection.source.nodeId, connection.target.nodeId);
  for (const node of nodes) {
    if (!node.parent) continue;
    link(children, node.parent, node.id);
    if (node.moduleId === "cascade.core.Output") link(successors, node.id, node.parent);
  }
  const reaches = (from: string, to: string): boolean => {
    const seen = new Set<string>();
    const stack = [from];
    while (stack.length) {
      const id = stack.pop()!;
      if (id === to) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push(...(successors.get(id) ?? []));
    }
    return false;
  };
  // Forward from each Loop, stopping at its own End. A box or subnet the body reaches joins it whole. A nested
  // block's End is passed through, and its Loop joins too when it is fed from outside, as long as the nested
  // block's result comes back to this End.
  const bodies = new Map<string, Set<string>>(); // Loop End id -> body, not counting the End
  for (const [start, end] of ends) {
    const before = faults.length;
    if (byId.get(start)!.parent !== byId.get(end)!.parent)
      fault(end, "runtime/loop-split", `Loop ${start} and its Loop End ${end} are not in the same box or subnet. Put both in one.`);
    const around = new Set<string>();
    for (let id = byId.get(start)!.parent; id && !around.has(id); id = byId.get(id)?.parent) around.add(id);
    const body = new Set<string>();
    const stack = [start];
    while (stack.length) {
      const id = stack.pop()!;
      if (id === end || body.has(id) || around.has(id)) continue;
      body.add(id);
      stack.push(...(successors.get(id) ?? []), ...(children.get(id) ?? []));
      const node = byId.get(id);
      if (node?.parent) stack.push(node.parent);
      const nested = starts.get(id);
      if (nested !== undefined && !body.has(nested) && reaches(id, end)) stack.push(nested);
      if (node?.moduleId === "cascade.core.Output" && node.parent && around.has(node.parent))
        fault(end, "runtime/loop-leaves", `A wire leaves block ${end} into the Output ${id} without going through its Loop End. Wire ${end} into ${id} instead.`);
    }
    const passes = connections.find(({ kind, source, target }) => kind === "data" && target.nodeId === end && target.inputName === "passes" && body.has(source.nodeId));
    if (passes)
      fault(end, "runtime/loop-passes-inside", `${passes.source.nodeId} is inside block ${end} and sets its passes, which are counted before the block runs. Wire passes from outside the block.`);
    if (faults.length === before) bodies.set(end, body);
  }
  const drop = new Set<string>();
  // The result followed all the way down, through any other block it enters: back into its own block is a loop with no first step.
  for (const [end, body] of bodies) {
    const seen = new Set<string>();
    const stack = [...(successors.get(end) ?? [])];
    while (stack.length) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      if (body.has(id)) {
        drop.add(end);
        fault(end, "runtime/loop-leaves", `${id} reads both the inside of block ${end} and its result. Take everything outside the block from its Loop End.`);
        break;
      }
      stack.push(...(successors.get(id) ?? []));
      for (const [other, inside] of bodies) if (inside.has(id) && !inside.has(end)) stack.push(other);
    }
  }
  for (const [end, body] of bodies) {
    for (const id of body) {
      const nestedStart = starts.get(id);
      if (nestedStart !== undefined && !body.has(nestedStart)) {
        drop.add(end);
        fault(end, "runtime/loop-crossed", `A wire leaves block ${end} into the Loop End ${id}, whose Loop is outside the block.`);
      }
    }
  }
  for (const { kind, source, target } of connections) {
    if (kind === "data") continue;
    for (const [end, body] of bodies) {
      if (![source.nodeId, target.nodeId].some((id) => id === end || body.has(id))) continue;
      drop.add(end);
      fault(end, "runtime/loop-trigger", `A trigger wire touches a loop block at ${source.nodeId} or ${target.nodeId}. A trigger cannot reach into a block.`);
    }
  }
  const pairs = [...bodies];
  for (const [index, [first, a]] of pairs.entries())
    for (const [second, b] of pairs.slice(index + 1)) {
      const shared = [...a].find((id) => b.has(id));
      if (shared === undefined || [...a].every((id) => b.has(id)) || [...b].every((id) => a.has(id))) continue;
      drop.add(first).add(second);
      fault(second, "runtime/loop-overlap", `Blocks ${first} and ${second} overlap without one inside the other, so ${shared} cannot belong to either.`, first);
    }
  for (const end of drop) bodies.delete(end);
  // A Loop Piece reads the Loop End found here, so only blocks that run are in it.
  for (const [start, end] of ends) if (!bodies.has(end)) ends.delete(start);

  const owner = new Map<string, string>();
  for (const node of nodes) {
    const holding = [...bodies].filter(([, body]) => body.has(node.id)).map(([end]) => end);
    holding.sort((a, b) => bodies.get(a)!.size - bodies.get(b)!.size);
    // A box inside the block is nearer its own children than the block is.
    const parentInside = node.parent !== undefined && holding.length > 0 && bodies.get(holding[0])!.has(node.parent);
    const direct = parentInside ? node.parent : (holding[0] ?? node.parent);
    if (direct) owner.set(node.id, direct);
  }
  return { byId, owner, ends, faults };
}
