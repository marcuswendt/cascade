import { isViewportRefine, type ViewportRefine } from '../../../packages/contracts/src/viewport.js';
import type { Node } from '@/nodes/Node';
import { onNeedStoredProps, setCookOverride } from '@/nodes/cookOverrides';

/** The substitutes a gesture goes through: `moving`, then the levels between it and the stored value. Empty when there is nothing to save. */
export function refineSteps(rule: ViewportRefine, stored: unknown): number[] {
  if (typeof stored !== 'number' || rule.moving === stored) return [];
  const between = (level: number) => level > Math.min(rule.moving, stored) && level < Math.max(rule.moving, stored);
  return [rule.moving, ...(rule.levels ?? []).filter(between)];
}

type NodeOf = (id: string) => Node | null | undefined;

/** Whether a node or one that feeds it has failed. Everything after a failure stays dirty and never cooks, so nothing may wait for it. */
function failed(node: Node, nodeOf: NodeOf, seen = new Set<Node>()): boolean {
  if (seen.has(node)) return false;
  seen.add(node);
  return node.hasSettledFailure || node.inputs.some(input => input.connections.some(({ from }) => {
    const source = nodeOf(from.nodeId);
    return !!source && failed(source, nodeOf, seen);
  }));
}

/**
 * Cooks a node at cheaper values while it moves, and at its own once it rests.
 *
 * Only `moved` starts it, and the caller takes that from stored props, never
 * from a redraw: a finished cook redraws, so anything else would loop. Each
 * step after the first waits for the cook before it, and the last step clears
 * the substitute, so a rest always ends on the stored value.
 */
export function createRefiner() {
  let held: { node: Node; prop: string; step: number; stillSince: number } | null = null;

  const put = (node: Node, prop: string, value: number | undefined) => { if (setCookOverride(node, prop, value)) node.markDirty(); };
  const stop = () => {
    const last = held;
    held = null;
    if (last) put(last.node, last.prop, undefined);
  };
  const forget = onNeedStoredProps(stop);

  return {
    stop,
    destroy() { stop(); forget(); },
    /** `node` holds the prop; `viewed` is the picture, which must have cooked too before the next level. */
    step(node: Node | null, rule: unknown, moved: boolean, now: number, viewed: Node | null = node, nodeOf: NodeOf = () => null): void {
      const valid = isViewportRefine(rule) ? rule : null;
      if (held && (held.node !== node || held.prop !== valid?.prop)) stop();
      if (!node || !valid || (!held && !moved)) return;
      const steps = refineSteps(valid, node.parameters.find(parameter => parameter.name === valid.prop)?.value);
      if (!steps.length) { stop(); return; }
      if (moved) {
        held = { node, prop: valid.prop, step: 0, stillSince: now };
        put(node, valid.prop, steps[0]);
        return;
      }
      if (!held || now - held.stillSince < (valid.idle ?? 250)) return;
      const cooking = (each: Node | null) => !!each && each.isDirty && !failed(each, nodeOf);
      if (held.step > 0 && (cooking(node) || cooking(viewed))) return;
      held.step += 1;
      if (held.step < steps.length) put(node, valid.prop, steps[held.step]);
      else stop();
    },
  };
}
