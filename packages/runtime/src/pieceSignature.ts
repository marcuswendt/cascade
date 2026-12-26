/**
 * Whether a loop's pieces can be reused, and what must be unchanged for that:
 * the signature `pieceMemory.ts` compares.
 */
import { whyNotPure } from "./pureNode.js";
import { loopPieceEnd, LOOP_PIECE_MODULE, nearestBox, nearestLoop, integerProp, type LoopLayout } from "./runtimeTopology.js";
import { LOOP_START_MODULE } from "./loopLayout.js";
import type { RuntimeConnection, RuntimeNode } from "./runtimeTypes.js";
import type { LoopSignature } from "./pieceMemory.js";

const PIECE_MODULE = "cascade.geo.Piece";

/** What `loopSignature` reads from the graph that is cooking. */
export interface SignatureGraph {
  readonly loops: LoopLayout;
  readonly connections: readonly RuntimeConnection[];
  /** The seed and whatever else is the same for every node. */
  readonly common: readonly unknown[];
  readonly output: (nodeId: string, name: string) => unknown;
  readonly input: (nodeId: string, name: string) => unknown;
}

/**
 * The signature of `owner`'s body, or nothing when the body must always run: a
 * node in it is not a pure function, or the loop is inside another one (an
 * unchanged outer piece skips it whole).
 *
 * `body` is every node inside, nested loops' too. The index is not in it:
 * pieces are kept by index. The count is, when the body can read it.
 */
export function loopSignature(
  owner: RuntimeNode,
  body: readonly RuntimeNode[],
  result: { readonly nodeId: string; readonly outputName: string } | undefined,
  count: number,
  graph: SignatureGraph,
): LoopSignature | undefined {
  if (nearestLoop(owner, graph.loops) || body.some(whyNotPure)) return undefined;
  const inside = new Map(body.map((node) => [node.id, node]));
  if (!result || !inside.has(result.nodeId)) return undefined;
  const wires = graph.connections.filter((wire) => inside.has(wire.target.nodeId));

  /** Reads this loop's piece from the pass, not from its wire. */
  const readsPiece = (id: string): boolean => {
    const node = inside.get(id);
    if (node?.moduleId === PIECE_MODULE) return nearestBox(node, graph.loops, "foreach") === owner;
    if (node?.moduleId !== LOOP_PIECE_MODULE) return false;
    const loop = wires.find((wire) => wire.target.nodeId === id && wire.target.inputName === "loop");
    return loopPieceEnd(node, loop?.source.nodeId, graph.loops) === owner;
  };
  // This block's Loop is given the whole geometry, which its pieces already stand for, unless a body node reads it.
  const ignored = new Set(
    body
      .filter((node) => node.moduleId === LOOP_START_MODULE && graph.loops.ends.get(node.id) === owner.id &&
        !wires.some((wire) => wire.source.nodeId === node.id && !readsPiece(wire.target.nodeId)))
      .map((node) => node.id),
  );

  const outside: unknown[] = [];
  for (const wire of wires)
    if (!inside.has(wire.source.nodeId) && !ignored.has(wire.target.nodeId))
      outside.push(graph.output(wire.source.nodeId, wire.source.outputName));
  for (const node of body)
    if (node.moduleId === "cascade.core.Input" && node.parent && !inside.has(node.parent))
      outside.push(graph.input(node.parent, `input_${integerProp(node.props.inputIndex)}`));

  const readsCount = wires.some((wire) => wire.source.outputName === "count" && readsPiece(wire.source.nodeId)) ||
    (result.outputName === "count" && readsPiece(result.nodeId));
  return {
    settings: [
      graph.common,
      readsCount ? count : null,
      [result.nodeId, result.outputName],
      body.map((node) => [node.id, node.moduleId, node.parent, node.bypassed, { ...node.props }, ignored.has(node.id) ? null : { ...node.inputs }]),
      wires.map(({ source, target, order, variadicIndex }) => [source.nodeId, source.outputName, target.nodeId, target.inputName, order, variadicIndex]),
    ],
    loaders: body.map((node) => node.registration.loadExecute),
    outside,
  };
}
