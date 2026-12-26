/**
 * Which pass of each loop a person looks at, and the values the nodes had in it.
 *
 * For viewing only. A port always holds the last pass's value, which is what
 * wires, saves and exports read; what a person looks at goes through
 * `shownValue`. `definition/loopView.ts` makes the choice and fills this.
 */
import { loopAbove, loopOwner } from './loopBoxes.js';
import { loopViewStore, type LoopPassInfo, type LoopView as StoredView } from './loopViewStore.js';
import type { Node } from './Node.js';

export type { LoopPassInfo };
export type LoopView = StoredView<Node>;

/** By loop: the pass chosen, from 0. Absent follows the last. */
export const loopChoices = new WeakMap<Node, number>();
/** By outermost loop. */
export const loopViews = loopViewStore as WeakMap<Node, LoopView>;

/** The values shown in place of the ports' own, or null while they are the same. Another object each time they change. */
export function shownValues(node: Node): LoopView['values'] {
  const owner = loopOwner<Node>(node);
  return (owner && loopViews.get(owner)?.values) ?? null;
}

/** What to show for a port: its value in the chosen pass of the loops around it. */
export function shownValue(node: Node, port: { readonly id: string; readonly name: string; readonly value?: unknown }): unknown {
  const values = shownValues(node);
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

/** The port as it is to be looked at: itself, or a stand-in that differs only in its value. */
export function shownPort<P extends Parameters<typeof shownValue>[1]>(node: Node, port: P): P {
  const value = shownValue(node, port);
  return value === port.value ? port : Object.create(port, { value: { value, enumerable: true } }) as P;
}
