import { isViewportRefine, type ViewportRefine } from '../../../packages/contracts/src/viewport.js';
import type { Node } from '@/nodes/Node';
import { onNeedStoredProps, setCookOverride } from '@/nodes/cookOverrides';

/** The substitutes a gesture goes through: `moving`, then the levels between it and the stored value. Empty when there is nothing to save. */
export function refineSteps(rule: ViewportRefine, stored: unknown): number[] {
  if (typeof stored !== 'number' || rule.moving === stored) return [];
  const between = (level: number) => level > Math.min(rule.moving, stored) && level < Math.max(rule.moving, stored);
  return [rule.moving, ...(rule.levels ?? []).filter(between)];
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
    step(node: Node | null, rule: unknown, moved: boolean, now: number): void {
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
      if (held.step > 0 && node.isDirty && !node.hasSettledFailure) return;
      held.step += 1;
      if (held.step < steps.length) put(node, valid.prop, steps[held.step]);
      else stop();
    },
  };
}
