/**
 * What `loopShown.ts` keeps, as a leaf: Node drops it and `loopBoxes.ts` names
 * it, and neither may import a file that imports them.
 */
export interface LoopPassInfo { readonly kind: 'piece' | 'step'; readonly index: number; readonly count: number }

/** What the cook of an outermost loop left to look at. */
export interface LoopView<N> {
  /** The pass shown of each loop in it, itself included. One that ran no pass is absent. */
  passes: ReadonlyMap<N, LoopPassInfo>;
  /** The same for the last pass of everything. */
  last: ReadonlyMap<N, LoopPassInfo>;
  /** Null while every loop shows its last pass, which the ports hold. */
  values: ReadonlyMap<N, Readonly<Record<string, unknown>>> | null;
  /** The choices `values` was made with. */
  applied: ReadonlyMap<N, number>;
  /** The choice shows once the loop next cooks: running it only to look is not safe. */
  waits: boolean;
}

/** By outermost loop. Typed for use in `loopShown.ts`. */
export const loopViewStore = new WeakMap<object, unknown>();

/** By outermost loop: where it last cooked, in words for a person. Absent before that, and where there is no choice. */
export const loopPlaces = new WeakMap<object, string>();
