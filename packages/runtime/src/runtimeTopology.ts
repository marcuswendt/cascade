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

export function isLoopContainer(node: RuntimeNode): boolean {
  return node.definition.container === "feedback" || node.definition.container === "foreach";
}

/**
 * The loop-ownership lookup. The nearest loop container above `node`, of
 * `kind` when given (passing through loops of the other kind), or of any kind.
 * Walks `parent` today; a loop block (part 3) becomes a second source here.
 */
export function nearestLoop(
  node: RuntimeNode,
  byId: ReadonlyMap<string, RuntimeNode>,
  kind?: LoopKind,
): RuntimeNode | undefined {
  const seen = new Set<string>([node.id]);
  let parentId = node.parent;
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) return undefined;
    if (isLoopContainer(parent) && (kind === undefined || parent.definition.container === kind))
      return parent;
    parentId = parent.parent;
  }
  return undefined;
}

/** Every node's nearest loop of any kind, by node id. Nodes with no loop above them are absent. */
function loopOwners(nodes: readonly RuntimeNode[]): Map<string, string> {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const owners = new Map<string, string>();
  for (const node of nodes) {
    const owner = nearestLoop(node, byId);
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
  const owners = loopOwners(nodes);
  const loopContainers = new Set(nodes.filter(isLoopContainer).map((node) => node.id));
  if (loopContainers.size) {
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

