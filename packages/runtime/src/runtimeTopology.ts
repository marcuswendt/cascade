import { misuse } from "./runtimeValues.js";
import {
  bundleFieldReferences,
} from "./expressions/bundlePaths.js";
import type { RuntimeConnection, RuntimeNode } from "./runtimeTypes.js";

export function integerProp(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) ? value : 0;
}

/** The loop container kinds: their children run once per step or piece, not in the main order. */
export type LoopKind = "feedback" | "foreach";

/** The open-canvas loop nodes. A block is a Loop, the Loop Pieces wired from it, and the Loop End wired back to it. */
const LOOP_START_MODULE = "cascade.geo.Loop";
export const LOOP_PIECE_MODULE = "cascade.geo.LoopPiece";
export const LOOP_END_MODULE = "cascade.geo.LoopEnd";

/** A box, or a block's Loop End: the nodes that run a loop's body. */
export function isLoopContainer(node: RuntimeNode): boolean {
  return node.definition.container === "feedback" || node.definition.container === "foreach" || node.moduleId === LOOP_END_MODULE;
}

/** The kind of loop a container runs. A Loop End runs by its mode: pieces (For Each) or passes (Feedback). */
export function loopKind(node: RuntimeNode): LoopKind | undefined {
  if (node.moduleId === LOOP_END_MODULE) return node.props.mode === "feedback" ? "feedback" : "foreach";
  const container = node.definition.container;
  return container === "feedback" || container === "foreach" ? container : undefined;
}

/**
 * Who directly owns each node's cooking, for one graph. A box's children are
 * owned by the box. A block's body (its Loop, its Loop Pieces, and everything
 * downstream of them up to its Loop End) is owned by its Loop End. Wires alone
 * pair a Loop End with its Loop, so nothing is stored and copy, paste and rename
 * need nothing special.
 */
export interface LoopLayout {
  readonly byId: ReadonlyMap<string, RuntimeNode>;
  /** The innermost of the block holding the node and its parent. */
  readonly owner: ReadonlyMap<string, string>;
  /** Each Loop's own Loop End. */
  readonly ends: ReadonlyMap<string, string>;
}

/** Builds the ownership layout. Throws on a block that cannot run: see the messages. */
export function loopLayout(
  nodes: readonly RuntimeNode[],
  connections: readonly RuntimeConnection[],
): LoopLayout {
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
    if (!start || start.moduleId !== LOOP_START_MODULE)
      misuse("runtime/loop-unpaired", `Loop End ${node.id} has no Loop wired into its loop input, so it does not know which block it ends.`);
    starts.set(node.id, start.id);
  }
  const ends = new Map<string, string>(); // Loop id -> its Loop End id
  for (const [end, start] of starts) {
    if (ends.has(start))
      misuse("runtime/loop-two-ends", `Loop ${start} has two Loop Ends, ${ends.get(start)} and ${end}. A block has one.`);
    ends.set(start, end);
  }
  for (const node of nodes)
    if (node.moduleId === LOOP_START_MODULE && !ends.has(node.id))
      misuse("runtime/loop-no-end", `Loop ${node.id} has no Loop End wired to it, so its block never finishes.`);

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
    if (byId.get(start)!.parent !== byId.get(end)!.parent)
      misuse("runtime/loop-split", `Loop ${start} and its Loop End ${end} are not in the same box or subnet. Put both in one.`);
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
        misuse("runtime/loop-leaves", `A wire leaves block ${end} into the Output ${id} without going through its Loop End. Wire ${end} into ${id} instead.`);
    }
    for (const id of successors.get(end) ?? [])
      if (body.has(id))
        misuse("runtime/loop-leaves", `${id} reads both the inside of block ${end} and its result. Take everything outside the block from its Loop End.`);
    const passes = connections.find(({ kind, source, target }) => kind === "data" && target.nodeId === end && target.inputName === "passes" && body.has(source.nodeId));
    if (passes)
      misuse("runtime/loop-passes-inside", `${passes.source.nodeId} is inside block ${end} and sets its passes, which are counted before the block runs. Wire passes from outside the block.`);
    bodies.set(end, body);
  }
  for (const [end, body] of bodies) {
    for (const id of body) {
      const nestedStart = starts.get(id);
      if (nestedStart !== undefined && !body.has(nestedStart))
        misuse("runtime/loop-crossed", `A wire leaves block ${end} into the Loop End ${id}, whose Loop is outside the block.`);
    }
  }
  const inBlock = new Set<string>();
  for (const [end, body] of bodies) {
    inBlock.add(end);
    for (const id of body) inBlock.add(id);
  }
  for (const connection of connections) {
    if (connection.kind === "data") continue;
    if (inBlock.has(connection.source.nodeId) || inBlock.has(connection.target.nodeId))
      misuse("runtime/loop-trigger", `A trigger wire touches a loop block at ${connection.source.nodeId} or ${connection.target.nodeId}. A trigger cannot reach into a block.`);
  }

  const owner = new Map<string, string>();
  for (const node of nodes) {
    const holding = [...bodies].filter(([, body]) => body.has(node.id)).map(([end]) => end);
    holding.sort((a, b) => bodies.get(a)!.size - bodies.get(b)!.size);
    for (let index = 0; index + 1 < holding.length; index += 1) {
      const outer = bodies.get(holding[index + 1])!;
      for (const id of bodies.get(holding[index])!)
        if (!outer.has(id))
          misuse("runtime/loop-overlap", `Blocks ${holding[index]} and ${holding[index + 1]} overlap without one inside the other, so ${node.id} cannot belong to either.`);
    }
    // A box inside the block is nearer its own children than the block is.
    const parentInside = node.parent !== undefined && holding.length > 0 && bodies.get(holding[0])!.has(node.parent);
    const direct = parentInside ? node.parent : (holding[0] ?? node.parent);
    if (direct) owner.set(node.id, direct);
  }
  return { byId, owner, ends };
}

/**
 * The loop-ownership lookup. The nearest loop container above `node`, of
 * `kind` when given (passing through loops of the other kind), or of any kind.
 */
export function nearestLoop(
  node: RuntimeNode,
  layout: LoopLayout,
  kind?: LoopKind,
): RuntimeNode | undefined {
  const seen = new Set<string>([node.id]);
  let ownerId = layout.owner.get(node.id);
  while (ownerId && !seen.has(ownerId)) {
    seen.add(ownerId);
    const owner = layout.byId.get(ownerId);
    if (!owner) return undefined;
    if (isLoopContainer(owner) && (kind === undefined || loopKind(owner) === kind))
      return owner;
    ownerId = layout.owner.get(ownerId);
  }
  return undefined;
}

/** The nearest box of `kind` around `node`, which is what Piece and Previous read. Blocks are passed over: a block has its Loop Piece. */
export function nearestBox(node: RuntimeNode, layout: LoopLayout, kind: LoopKind): RuntimeNode | undefined {
  const seen = new Set<string>();
  for (let id = node.parent; id && !seen.has(id); id = layout.byId.get(id)?.parent) {
    seen.add(id);
    const box = layout.byId.get(id);
    if (box?.definition.container === kind) return box;
  }
  return undefined;
}

/** The Loop End whose piece a Loop Piece reads: that of the Loop wired into it, however deep it sits. Wired through another node, the nearest block. */
export function loopPieceEnd(node: RuntimeNode, sourceId: string | undefined, layout: LoopLayout): RuntimeNode | undefined {
  const own = sourceId === undefined ? undefined : layout.ends.get(sourceId);
  if (own !== undefined) return layout.byId.get(own);
  let owner = nearestLoop(node, layout);
  while (owner && owner.moduleId !== LOOP_END_MODULE) owner = nearestLoop(owner, layout);
  return owner;
}

/** Every node's nearest loop of any kind, by node id. Nodes with no loop above them are absent. */
function loopOwners(layout: LoopLayout, nodes: readonly RuntimeNode[]): Map<string, string> {
  const owners = new Map<string, string>();
  for (const node of nodes) {
    const owner = nearestLoop(node, layout);
    if (owner) owners.set(node.id, owner.id);
  }
  return owners;
}

/** The loop containers around `id` from nearest outward, of any kind. `id` itself is not included. */
function loopChain(id: string, owners: ReadonlyMap<string, string>): string[] {
  const chain: string[] = [];
  let owner = owners.get(id);
  while (owner && !chain.includes(owner)) {
    chain.push(owner);
    owner = owners.get(owner);
  }
  return chain;
}

/** A node `cookConcurrently` never overlaps with another; see there. */
export function cooksAlone(node: RuntimeNode): boolean {
  if (isLoopContainer(node)) return true;
  if (node.definition.capabilities?.includes("gpu")) return true;
  const ports = [
    ...Object.values(node.definition.inputs ?? {}),
    ...Object.values(node.definition.outputs ?? {}),
  ];
  return ports.some((port) => port.kind === "trigger");
}

export function isGated(node: RuntimeNode): boolean {
  return Object.values(node.definition.inputs ?? {}).some(
    (input) => input.kind === "trigger",
  );
}

export function outputName(node: RuntimeNode | undefined, index: number): string {
  const name = Object.keys(node?.definition.outputs ?? {})[index];
  if (!name)
    misuse("runtime/invalid-connection", `Unknown output index ${index}`);
  return name;
}
/**
 * The declared name of a node's variadic input, if it has exactly one.
 *
 * `input_0`, `input_1`, ... is the wire spelling for the Nth connection into a
 * variadic input: it is what Studio's port list produces and what saved graphs
 * carry, and it is not the port's declared name. Translating it used to be
 * conditional on the target being `cascade.core.Switch` or `cascade.core.Merge`,
 * which made variadic wiring a property of two module ids rather than of a
 * definition, so `cascade.geo.Merge` and any project node declaring
 * `variadic: true` could not be wired at all. Marcus called that a bug and asked
 * for the general fix, 2026-09-04.
 *
 * Derived from the definition, so a node whose input is declared variadic
 * accepts `input_N` whoever wrote it. Two variadic inputs on one definition make
 * `input_N` genuinely ambiguous, so nothing is guessed and the connection is
 * refused as an unknown port; no definition declares two today, and the honest
 * failure is better than picking the first one.
 */
export function variadicInputName(node: RuntimeNode): string | undefined {
  const names = Object.entries(node.definition.inputs ?? {})
    .filter(([, input]) => input.kind === "data" && input.variadic === true)
    .map(([name]) => name);
  return names.length === 1 ? names[0] : undefined;
}
export function inputName(node: RuntimeNode | undefined, index: number): string {
  const name = Object.keys(node?.definition.inputs ?? {})[index];
  if (!name)
    misuse("runtime/invalid-connection", `Unknown input index ${index}`);
  return name;
}
export function validateTopology(
  nodes: readonly RuntimeNode[],
  connections: readonly RuntimeConnection[],
): void {
  topological(nodes, connections);
}
export function topological(
  nodes: readonly RuntimeNode[],
  connections: readonly RuntimeConnection[],
): RuntimeNode[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const indegree = new Map(nodes.map((node) => [node.id, 0]));
  const outgoing = new Map(nodes.map((node) => [node.id, [] as string[]]));
  for (const dependency of graphDependencies(nodes, connections)) {
    outgoing.get(dependency.sourceId)!.push(dependency.targetId);
    indegree.set(
      dependency.targetId,
      indegree.get(dependency.targetId)! + 1,
    );
  }
  const queue = nodes.filter((node) => indegree.get(node.id) === 0);
  const result: RuntimeNode[] = [];
  let queueIndex = 0;
  while (queueIndex < queue.length) {
    const node = queue[queueIndex++];
    result.push(node);
    for (const id of outgoing.get(node.id)!) {
      indegree.set(id, indegree.get(id)! - 1);
      if (indegree.get(id) === 0)
        queue.push(byId.get(id)!);
    }
  }
  if (result.length !== nodes.length)
    misuse("runtime/cycle", "Graph contains a data or trigger cycle");
  return result;
}

export interface NodeDependency {
  readonly sourceId: string;
  readonly targetId: string;
}

export function graphDependencies(
  nodes: readonly RuntimeNode[],
  connections: readonly RuntimeConnection[],
): readonly NodeDependency[] {
  const dependencies = new Map<string, NodeDependency>();
  for (const connection of connections) {
    const dependency = {
      sourceId: connection.source.nodeId,
      targetId: connection.target.nodeId,
    };
    dependencies.set(`${dependency.sourceId}\0${dependency.targetId}`, dependency);
  }
  for (const dependency of dataDependencies(nodes, connections))
    dependencies.set(`${dependency.sourceId}\0${dependency.targetId}`, dependency);
  return [...dependencies.values()];
}

export function dataDependencies(
  nodes: readonly RuntimeNode[],
  connections: readonly RuntimeConnection[],
): readonly NodeDependency[] {
  const dependencies = new Map<string, NodeDependency>();
  for (const connection of connections) {
    if (connection.kind !== "data") continue;
    const dependency = {
      sourceId: connection.source.nodeId,
      targetId: connection.target.nodeId,
    };
    dependencies.set(`${dependency.sourceId}\0${dependency.targetId}`, dependency);
  }
  for (const node of nodes) {
    if (!node.parent) continue;
    if (node.moduleId === "cascade.core.Input") {
      const inputName = `input_${integerProp(node.props.inputIndex)}`;
      const source = connections.find(
        (connection) =>
          connection.kind === "data" &&
          connection.target.nodeId === node.parent &&
          connection.target.inputName === inputName,
      );
      if (source) {
        const dependency = {
          sourceId: source.source.nodeId,
          targetId: node.id,
        };
        dependencies.set(`${dependency.sourceId}\0${dependency.targetId}`, dependency);
      }
    } else if (node.moduleId === "cascade.core.Output") {
      const dependency = { sourceId: node.id, targetId: node.parent };
      dependencies.set(`${dependency.sourceId}\0${dependency.targetId}`, dependency);
    }
  }
  /**
   * Project data dependencies across every Feedback boundary they cross.
   *
   * Feedback descendants are removed from the main execution order because
   * their container runs them. Therefore an outside source wired to a child
   * must delay every enclosing container, and a child wired to an outside
   * consumer must make that consumer wait for the container. Nested or sibling
   * loops need the same projection between their scheduled containers.
   *
   * Shared ancestors are excluded: a wire whose endpoints are already inside
   * the same loop orders the children only. Projecting it onto that shared
   * container would create a false container-to-itself cycle.
   */
  const loopContainers = new Set(nodes.filter(isLoopContainer).map((node) => node.id));
  if (loopContainers.size) {
    const owners = loopOwners(loopLayout(nodes, connections), nodes);
    const feedbackLineage = (id: string): readonly string[] => [
      ...(loopContainers.has(id) ? [id] : []),
      ...loopChain(id, owners),
    ];
    const add = (sourceId: string, targetId: string): void => {
      if (sourceId === targetId) return;
      const dependency = { sourceId, targetId };
      dependencies.set(`${sourceId}\0${targetId}`, dependency);
    };
    for (const connection of connections) {
      if (connection.kind !== "data") continue;
      const sourceLineage = feedbackLineage(connection.source.nodeId);
      const targetLineage = feedbackLineage(connection.target.nodeId);
      const sourceSet = new Set(sourceLineage);
      const targetSet = new Set(targetLineage);
      const crossedFrom = sourceLineage.filter((id) => !targetSet.has(id));
      const crossedInto = targetLineage.filter((id) => !sourceSet.has(id));

      if (crossedFrom.length > 0 && crossedInto.length > 0) {
        for (const sourceId of crossedFrom)
          for (const targetId of crossedInto) add(sourceId, targetId);
      } else if (crossedFrom.length > 0) {
        for (const sourceId of crossedFrom)
          add(sourceId, connection.target.nodeId);
      } else {
        for (const targetId of crossedInto)
          add(connection.source.nodeId, targetId);
      }
    }
  }
  return [...dependencies.values()];
}
/** Every path an expression names through ch/chs/chv. */
export function expressionPaths(expression: string): string[] {
  const paths: string[] = [];
  const pattern = /\b(?:ch|chs|chv)\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(expression)) !== null) paths.push(match[1]);
  return paths;
}

/** Whether any of a node's bound parameters reads a wired bundle field. */
export function readsBundleFields(node: RuntimeNode): boolean {
  for (const binding of Object.values(node.bindings))
    if (binding.expression)
      for (const reference of bundleFieldReferences(binding.expression)) {
        const input = node.definition.inputs?.[reference.port];
        if (input?.kind === "data" && input.type === "bundle") return true;
      }
  return false;
}

