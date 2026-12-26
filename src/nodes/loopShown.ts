/**
 * Which pass of each loop a person looks at, and the values the nodes had in it.
 *
 * For viewing only. A port always holds the last pass's value, which is what
 * wires, saves and exports read; what a person looks at goes through
 * `shownValue`. `definition/loopView.ts` makes the choice and fills this.
 */
import { loopAbove, loopOwner } from './loopBoxes.js';
import type { Node } from './Node.js';

export interface LoopPassInfo { readonly kind: 'piece' | 'step'; readonly index: number; readonly count: number }

/** What the cook of an outermost loop left to look at. */
export interface LoopView {
  /** The pass shown of each loop in it, itself included. One that ran no pass is absent. */
  passes: ReadonlyMap<Node, LoopPassInfo>;
  /** The same for the last pass of everything. */
  last: ReadonlyMap<Node, LoopPassInfo>;
  /** Null while every loop shows its last pass, which the ports hold. */
  values: ReadonlyMap<Node, Readonly<Record<string, unknown>>> | null;
  /** The choices `values` was made with. */
  applied: ReadonlyMap<Node, number>;
  /** The choice shows once the loop next cooks: running it only to look is not safe. */
  waits: boolean;
}

/** By loop: the pass chosen, from 0. Absent follows the last. */
export const loopChoices = new WeakMap<Node, number>();
/** By outermost loop. */
export const loopViews = new WeakMap<Node, LoopView>();

/** What to show for a port: its value in the chosen pass of the loops around it. */
export function shownValue(node: Node, port: { readonly id: string; readonly name: string; readonly value?: unknown }): unknown {
  const owner = loopOwner<Node>(node);
  const values = owner && loopViews.get(owner)?.values;
  if (!values) return port.value;
  const output = node.outputs.find(({ id }) => id === port.id);
  if (output) return values.has(node) ? values.get(node)![port.name] : port.value;
  const wire = node.inputs.find(({ id }) => id === port.id)?.connections[0];
  const source = wire && node.graphNode(wire.from.nodeId);
  const from = source?.outputs.find(({ id }) => id === wire!.from.portId);
  if (!source || !from || !values.has(source)) return port.value;
  // A reader outside the source's own loop was given that loop's last pass.
  const loop = loopAbove<Node>(source);
  for (let around = loopAbove<Node>(node); around; around = loopAbove<Node>(around)) if (around === loop) return values.get(source)![from.name];
  return port.value;
}
