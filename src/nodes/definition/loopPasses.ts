/** Keeps, while a loop runs, the values of the pass a person chose to look at. */
import type { LoopPass } from '../../../packages/runtime/src/types.js';
import { isLoop, loopAbove } from '../loopBoxes.js';
import { loopChoices, loopViews, type LoopPassInfo, type LoopView } from '../loopShown.js';
import type { Node } from '../Node.js';
import { pinStudioImage } from './studioImages.js';

type Values = Readonly<Record<string, unknown>>;
interface Shot { readonly info: LoopPassInfo; readonly values: ReadonlyMap<Node, Values>; readonly inner: ReadonlyMap<Node, Shot>; readonly unpin: readonly (() => void)[] }

/** The loops of a cook: which nodes and which loops each holds directly. */
function loopsOf(box: Node, members: readonly Node[]) {
  const loops = new Map([box, ...members.filter(member => isLoop<Node>(member))].map(loop => [loop, { nodes: [] as Node[], inner: [] as Node[] }]));
  for (const member of members) {
    const around = loops.get(loopAbove<Node>(member)!);
    around?.nodes.push(member);
    if (loops.has(member)) around?.inner.push(member);
  }
  return loops;
}

const letGo = (shot: Shot | undefined): void => {
  for (const release of shot?.unpin ?? []) release();
  for (const inner of shot?.inner.values() ?? []) letGo(inner);
};

/** Follows one pass of each loop: the chosen one, else the last. `read` is absent to keep only the counts. */
function follow(loops: ReturnType<typeof loopsOf>, chosen: ReadonlyMap<Node, number>, read?: (node: Node) => Values) {
  const held = new Map<Node, Shot>();
  return {
    held,
    pass(loop: Node, { kind, index, count }: LoopPass): void {
      const { nodes, inner } = loops.get(loop)!;
      // Once a loop around it holds its pass, this one is running for a pass nobody sees.
      let late = false;
      for (let around = loopAbove<Node>(loop); around && !late; around = loopAbove<Node>(around)) late = held.has(around);
      const wanted = !late && index === Math.min(chosen.get(loop) ?? count - 1, count - 1);
      if (wanted) {
        const values = new Map(read ? nodes.map(node => [node, read(node)] as const) : []);
        held.set(loop, {
          info: { kind, index, count },
          values,
          inner: new Map(inner.flatMap(at => held.has(at) ? [[at, held.get(at)!] as const] : [])),
          unpin: [...values.values()].flatMap(outputs => Object.values(outputs)).flatMap(value => pinStudioImage(value) ?? []),
        });
      }
      for (const at of inner) {
        if (!wanted) letGo(held.get(at));
        held.delete(at);
      }
    },
  };
}

/** The pictures each published view keeps. */
const pins = new WeakMap<LoopView, Shot>();

export function watchPasses(box: Node, members: readonly Node[], read: (node: Node) => Values) {
  const loops = loopsOf(box, members);
  const byId = new Map([...loops.keys()].map(loop => [loop.id, loop]));
  const applied = new Map([...loops.keys()].flatMap(loop => loopChoices.has(loop) ? [[loop, loopChoices.get(loop)!] as const] : []));
  const last = follow(loops, new Map());
  const shown = applied.size ? follow(loops, applied, read) : null;
  const flat = (shot: Shot | undefined, passes = new Map<Node, LoopPassInfo>(), values = new Map<Node, Values>(), loop = box) => {
    if (shot) {
      passes.set(loop, shot.info);
      for (const [node, outputs] of shot.values) values.set(node, outputs);
      for (const [at, inner] of shot.inner) flat(inner, passes, values, at);
    }
    return { passes, values };
  };
  return {
    pass(pass: LoopPass): void {
      const loop = byId.get(pass.loopId);
      if (!loop) return;
      last.pass(loop, pass);
      shown?.pass(loop, pass);
    },
    /** The chosen pass of the outermost loop is over, so a run only to look can stop. */
    get found(): boolean { return !!shown?.held.has(box); },
    /** Kept values, for the texture store. */
    *held(): Iterable<unknown> {
      for (const shot of shown?.held.values() ?? []) for (const outputs of flat(shot).values.values()) yield* Object.values(outputs);
    },
    /** Shows what was kept. `counts` is what the last whole cook counted, for a run that stopped early. */
    publish(counts?: LoopView['last']): void {
      const before = loopViews.get(box);
      const { passes, values } = flat(shown?.held.get(box));
      // A loop inside that ran no pass there shows nothing, not another pass's values.
      const all = shown ? new Map(members.map(node => [node, values.get(node) ?? {}])) : null;
      const ended = counts ?? flat(last.held.get(box)).passes;
      const view: LoopView = { passes: shown ? passes : ended, last: ended, values: all, applied, waits: false };
      if (shown?.held.has(box)) pins.set(view, shown.held.get(box)!);
      loopViews.set(box, view);
      if (before) letGo(pins.get(before));
    },
    /** A run whose values nobody will see. */
    drop(): void { for (const shot of shown?.held.values() ?? []) letGo(shot); },
  };
}
