/** The worker's side: runs one loop at a time from its plan and sends back every output. `loopThread.ts` is the page's. */
import { Crossing, packError, type CrossingError, type CrossingMessage } from '../../../packages/runtime/src/loopWorker/index.js';
import { PieceMemory, type NodeNotice } from '../../../packages/runtime/src/pieceMemory.js';
import type { RuntimeCapabilities } from '../../../packages/runtime/src/types.js';
import { solidKernel } from '../geo/manifoldKernel.js';
import type { LoopPassInfo } from '../loopViewStore.js';
import { flatten, followPasses } from './loopFollow.js';
import { LoopFault, openLoop, planModules, type LoopPlan } from './loopRun.js';
import { clock, type NodeStart } from './loopWatch.js';

/** With `look`, a run is only for the chosen pass: it stops there and gives no outputs. */
export type ServedPlan = LoopPlan & { readonly look: boolean };

/** A run holds one value, a `ServedPlan`; each node that starts is posted on `starts`. `cancel` asks the run of that number to stop. */
export type LoopRequest = { readonly run: number; readonly message: CrossingMessage; readonly starts: MessagePort } | { readonly cancel: number };

/** What each reply says about its run. */
export type LoopOutcome =
  /** `message` holds the plan's `outputs`, in that order, then what each node of `kept` had in the chosen pass. */
  | {
    readonly kind: 'done';
    /** Each loop's last pass, and the one chosen. */
    readonly last: ReadonlyMap<string, LoopPassInfo>;
    readonly shown: ReadonlyMap<string, LoopPassInfo>;
    readonly kept: readonly string[];
    readonly notices: readonly NodeNotice[];
  }
  | { readonly kind: 'fault'; readonly text: string; readonly nodeId?: string }
  | { readonly kind: 'error'; readonly error: CrossingError }
  /** A result cannot leave the worker. */
  | { readonly kind: 'refused' };

/** `ready` comes once, when the worker has loaded. Then one reply per run; without a `message` the worker can no longer be used. */
export type LoopReply = { readonly ready: true } | LoopAnswer;
export type LoopAnswer = { readonly run: number } & ({ readonly message: CrossingMessage; readonly outcome: LoopOutcome } | { readonly broken: string });

/** Of a worker's own scope or a message port. */
export interface LoopServerPort {
  postMessage(message: LoopReply): void;
  onmessage: ((event: { readonly data: LoopRequest }) => void) | null;
}

/** All that a loop which may cook here asks of its host: see `loopMove`. */
const HOST_OF: Readonly<Record<string, RuntimeCapabilities>> = {
  'cascade.geo.Boolean': { assets: { solids: solidKernel } } as unknown as RuntimeCapabilities,
};

export function serveLoops(port: LoopServerPort): void {
  const crossing = new Crossing();
  /** Of every loop of the graph: a worker serves one graph, and ends with it. */
  const pieces = new PieceMemory();
  let current: { readonly run: number; readonly stop: AbortController } | undefined;

  async function cook(plan: ServedPlan, stop: AbortController, starts: MessagePort): Promise<{ outcome: LoopOutcome; message: CrossingMessage }> {
    const nothing = (outcome: LoopOutcome) => ({ outcome, message: crossing.pack([]) });
    const modules = planModules(plan);
    const moduleOf = new Map(plan.nodes.map(({ id, module }) => [id, module]));
    const started = (id?: string): void => starts.postMessage([id, clock()] satisfies NodeStart);
    try {
      // What the plan does not bring is a built-in, which the runtime finds itself.
      const loop = await openLoop(plan, { resolve: id => modules.get(id), capabilitiesOf: id => HOST_OF[moduleOf.get(id) ?? ''], pieces, started });
      try {
        const last = followPasses(plan.loops, new Map());
        const shown = plan.chosen.length ? followPasses(plan.loops, new Map(plan.chosen), loop.valuesOf) : null;
        const found = (): boolean => plan.look && !!shown?.held.has(plan.boxId);
        const fault = await loop.run(stop.signal, pass => {
          last.pass(pass);
          shown?.pass(pass);
          if (found()) stop.abort();
          // Joining the pieces is no node's time.
          if (pass.index === pass.count - 1) started();
        });
        if (fault && !found()) throw fault;
        const kept = flatten(plan.boxId, shown?.held.get(plan.boxId));
        const values = (plan.look ? [] : plan.outputs).flatMap(({ id, ports }) => {
          const cooked = loop.valuesOf(id);
          return ports.map(([name]) => ({ nodeId: id, port: name, value: cooked[name], once: true }));
        });
        for (const [nodeId, value] of kept.values) values.push({ nodeId, port: 'the chosen pass', value, once: true });
        try {
          return {
            message: crossing.pack(values),
            outcome: { kind: 'done', last: flatten(plan.boxId, last.held.get(plan.boxId)).passes, shown: kept.passes, kept: [...kept.values.keys()], notices: loop.notices },
          };
        } catch {
          return nothing({ kind: 'refused' });
        }
      } finally {
        loop.dispose();
      }
    } catch (error) {
      if (error instanceof LoopFault) return nothing({ kind: 'fault', text: error.message, ...(error.nodeId === undefined ? {} : { nodeId: error.nodeId }) });
      return nothing({ kind: 'error', error: packError(error) });
    }
  }

  async function serve({ run, message, starts }: Extract<LoopRequest, { run: number }>): Promise<void> {
    const stop = new AbortController();
    current = { run, stop };
    try {
      crossing.nextRun();
      const [plan] = crossing.unpack(message);
      port.postMessage({ run, ...await cook(plan as ServedPlan, stop, starts) });
    } catch (error) {
      // Unread values would leave the two sides out of step for good.
      port.postMessage({ run, broken: error instanceof Error ? error.message : String(error) });
    }
  }

  port.onmessage = ({ data }) => {
    if ('cancel' in data) {
      if (current?.run === data.cancel) current.stop.abort();
    } else void serve(data);
  };
  port.postMessage({ ready: true });
}
