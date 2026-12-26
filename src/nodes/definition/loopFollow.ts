/** Follows one pass of each loop while a plan runs, by node id, so that the page and a worker keep the same one. */
import type { LoopPass } from '../../../packages/runtime/src/types.js';
import type { LoopPassInfo } from '../loopViewStore.js';

export type Values = Readonly<Record<string, unknown>>;

/** A loop of a plan, and the nodes and loops it holds directly. */
export interface PlanLoop {
  readonly id: string;
  readonly above?: string;
  readonly nodes: readonly string[];
  readonly inner: readonly string[];
}

/** One pass of a loop, with that pass's own passes of the loops inside it. */
export interface Shot { readonly info: LoopPassInfo; readonly values: ReadonlyMap<string, Values>; readonly inner: ReadonlyMap<string, Shot>; readonly unpin: readonly (() => void)[] }

/** The passes kept, by loop, and the values the nodes had in them. */
export interface Kept { readonly passes: ReadonlyMap<string, LoopPassInfo>; readonly values: ReadonlyMap<string, Values> }

export const letGo = (shot: Shot | undefined): void => {
  for (const release of shot?.unpin ?? []) release();
  for (const inner of shot?.inner.values() ?? []) letGo(inner);
};

/** The chosen pass of each loop, else its last. `read` is absent to keep only the counts. */
export function followPasses(
  plan: readonly PlanLoop[],
  chosen: ReadonlyMap<string, number>,
  read?: (nodeId: string) => Values,
  pin: (value: unknown) => (() => void) | undefined = () => undefined,
) {
  const loops = new Map(plan.map(loop => [loop.id, loop]));
  const held = new Map<string, Shot>();
  return {
    held,
    pass({ loopId, kind, index, count }: LoopPass): void {
      const loop = loops.get(loopId);
      if (!loop) return;
      // Once a loop around it holds its pass, this one is running for a pass nobody sees.
      let late = false;
      for (let above = loop.above; above !== undefined && !late; above = loops.get(above)?.above) late = held.has(above);
      const wanted = !late && index === Math.min(chosen.get(loopId) ?? count - 1, count - 1);
      if (wanted) {
        const values = new Map(read ? loop.nodes.map(id => [id, read(id)] as const) : []);
        held.set(loopId, {
          info: { kind, index, count },
          values,
          inner: new Map(loop.inner.flatMap(id => held.has(id) ? [[id, held.get(id)!] as const] : [])),
          unpin: [...values.values()].flatMap(outputs => Object.values(outputs)).flatMap(value => pin(value) ?? []),
        });
      }
      for (const id of loop.inner) {
        if (!wanted) letGo(held.get(id));
        held.delete(id);
      }
    },
  };
}

export function flatten(loopId: string, shot: Shot | undefined): Kept {
  const passes = new Map<string, LoopPassInfo>();
  const values = new Map<string, Values>();
  const add = (id: string, { info, values: own, inner }: Shot): void => {
    passes.set(id, info);
    for (const [node, outputs] of own) values.set(node, outputs);
    for (const [at, below] of inner) add(at, below);
  };
  if (shot) add(loopId, shot);
  return { passes, values };
}
