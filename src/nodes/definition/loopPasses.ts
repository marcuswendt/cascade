/** Shows the pass a person chose to look at, and keeps its values while a loop runs on the page. */
import type { LoopPass } from '../../../packages/runtime/src/types.js';
import { loopViews, type LoopView } from '../loopShown.js';
import type { Node } from '../Node.js';
import { flatten, followPasses, letGo, type Kept, type Shot, type Values } from './loopFollow.js';
import type { PreparedLoop } from './loopPlan.js';
import { pinStudioImage } from './studioImages.js';

/** The pictures each published view keeps. */
const pins = new WeakMap<LoopView, Shot>();

/**
 * Shows the kept pass. `last` counts the last passes, by loop: a run that
 * stopped early has the ones of the last whole cook instead.
 */
export function showPasses(box: Node, { plan, members, inside }: PreparedLoop, last: Kept['passes'] | LoopView['last'], shown: Kept, pinned?: Shot): void {
  const before = loopViews.get(box);
  const byNode = <V>(of: ReadonlyMap<string | Node, V>) => new Map([...of].map(([at, value]) => [typeof at === 'string' ? inside.get(at)! : at, value] as const));
  const ended = byNode(last);
  const chosen = plan.chosen.length > 0;
  const view: LoopView = {
    passes: chosen ? byNode(shown.passes) : ended,
    last: ended,
    // A loop inside that ran no pass there shows nothing, not another pass's values.
    values: chosen ? new Map(members.map(node => [node, shown.values.get(node.id) ?? {}])) : null,
    applied: byNode(new Map(plan.chosen)),
    waits: false,
  };
  if (pinned) pins.set(view, pinned);
  loopViews.set(box, view);
  if (before) letGo(pins.get(before));
}

export function watchPasses(box: Node, prepared: PreparedLoop, read: (nodeId: string) => Values) {
  const { loops, chosen } = prepared.plan;
  const last = followPasses(loops, new Map());
  const shown = chosen.length ? followPasses(loops, new Map(chosen), read, pinStudioImage) : null;
  return {
    pass(pass: LoopPass): void {
      last.pass(pass);
      shown?.pass(pass);
    },
    /** The chosen pass of the outermost loop is over, so a run only to look can stop. */
    get found(): boolean { return !!shown?.held.has(box.id); },
    /** Kept values, for the texture store. */
    *held(): Iterable<unknown> {
      for (const [id, shot] of shown?.held ?? []) for (const outputs of flatten(id, shot).values.values()) yield* Object.values(outputs);
    },
    /** Shows what was kept. `counts` is what the last whole cook counted, for a run that stopped early. */
    publish(counts?: LoopView['last']): void {
      const shot = shown?.held.get(box.id);
      showPasses(box, prepared, counts ?? flatten(box.id, last.held.get(box.id)).passes, flatten(box.id, shot), shot);
    },
    /** A run whose values nobody will see. */
    drop(): void { for (const shot of shown?.held.values() ?? []) letGo(shot); },
  };
}
