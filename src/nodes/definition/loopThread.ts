/**
 * The page's side of the loop worker: which loops go, and one worker for each
 * open graph, which runs them one at a time. A loop that cannot go, or whose
 * worker fails, cooks on the page.
 *
 * Off unless asked for, with `?loopWorker=1` or `cascade-loop-worker` set to
 * `1` in the browser's local storage.
 */
import { builtinNodeRegistration } from '../../../packages/runtime/src/builtins/index.js';
import { Crossing, loopMove, type LoopStays } from '../../../packages/runtime/src/loopWorker/index.js';
import type { GraphHost } from '../graphHost.js';
import { loopChoices } from '../loopShown.js';
import type { Node } from '../Node.js';
import type { PreparedLoop } from './loopPlan.js';
import type { LoopPlan } from './loopRun.js';
import type { LoopOutcome, LoopReply, LoopRequest } from './loopServe.js';

/** A `Worker`, as far as it is used here. */
export interface LoopWorkerPort {
  postMessage(message: LoopRequest): void;
  terminate(): void;
  onmessage: ((event: { readonly data: LoopReply }) => void) | null;
  onmessageerror: ((event: unknown) => void) | null;
  onerror: ((event: { readonly message?: string }) => void) | null;
}

function askedFor(): boolean {
  try {
    const query = new URLSearchParams(globalThis.location?.search ?? '').get('loopWorker');
    return (query ?? globalThis.localStorage?.getItem('cascade-loop-worker')) === '1';
  } catch {
    return false; // storage the browser refuses
  }
}

export const loopWorkers = {
  /** Only a page has a thread to keep free: in a worker already, a loop stays where it is. */
  on: typeof document !== 'undefined' && typeof Worker === 'function' && askedFor(),
  start: (): LoopWorkerPort => new Worker(new URL('./loopWorker.ts', import.meta.url), { type: 'module', name: 'cascade-loops' }) as unknown as LoopWorkerPort,
  /** Set once a worker did not start or died: loops then stay on the page until a reload. */
  failed: false,
};

/** "yes", or what keeps a loop on the page. */
export function mayMove(box: Node, { plan, members, registrations }: PreparedLoop): 'yes' | LoopStays {
  // The values of a chosen pass are read while the loop runs.
  const chosen = [box, ...members].find(node => loopChoices.has(node));
  if (chosen) return { nodeId: chosen.id, reason: 'shows a chosen pass' };
  const body = [];
  let owner;
  for (const { id, module, props = {} } of plan.nodes) {
    // What the plan brings itself, a stand-in or a bypassed node, needs nothing.
    const registration = registrations.get(module);
    if (!registration) continue;
    if (builtinNodeRegistration(module)?.definition !== registration.definition) return { nodeId: id, reason: 'is a project node' };
    const node = {
      id, moduleId: module, definition: registration.definition, bindings: props, execute: registration.loadExecute,
      props: Object.fromEntries(Object.entries(props).map(([name, { value }]) => [name, value])),
    };
    if (id === box.id) owner = node;
    else body.push(node);
  }
  return owner ? loopMove(owner, body) : { nodeId: box.id, reason: 'is bypassed' };
}

/** What a run gave: each node's outputs, or how it failed. */
export type LoopResult =
  | (Extract<LoopOutcome, { kind: 'done' }> & { readonly values: ReadonlyMap<string, Record<string, unknown>> })
  | Extract<LoopOutcome, { kind: 'fault' | 'error' }>;

/** The worker is gone. The loop it ran cooks on the page. */
class WorkerGone extends Error {}

export class LoopThread {
  private worker: LoopWorkerPort | undefined;
  /** Goes with the worker: neither is any use without the other. */
  private crossing = new Crossing();
  private last: Promise<unknown> = Promise.resolve();
  private runs = 0;
  private waiting: { resolve(reply: LoopReply): void; reject(error: Error): void } | undefined;
  private closed = false;

  /** Runs a plan once the loops before it are done. Nothing means it has to cook on the page. */
  run(plan: LoopPlan, signal: AbortSignal | null): Promise<LoopResult | undefined> {
    const turn = this.last.then(() => this.cook(plan, signal));
    this.last = turn.catch(() => {});
    return turn;
  }

  /** The graph was closed. */
  end(): void {
    this.closed = true;
    this.stop(new Error('the graph was closed'));
  }

  private async cook(plan: LoopPlan, signal: AbortSignal | null): Promise<LoopResult | undefined> {
    signal?.throwIfAborted();
    if (this.closed) throw new Error('the graph was closed');
    if (loopWorkers.failed) return undefined;
    const run = this.runs += 1;
    const cancel = (): void => { this.worker?.postMessage({ cancel: run }); };
    try {
      const worker = this.worker ??= this.start();
      this.crossing.nextRun();
      let message;
      try {
        message = this.crossing.pack([{ nodeId: plan.boxId, port: 'loop', value: plan }]);
      } catch {
        return undefined; // a value that cannot cross
      }
      const answered = new Promise<LoopReply>((resolve, reject) => { this.waiting = { resolve, reject }; });
      answered.catch(() => {}); // `postMessage` may throw before anyone waits
      try {
        worker.postMessage({ run, message });
      } catch (error) {
        throw new WorkerGone(String(error));
      }
      signal?.addEventListener('abort', cancel);
      const reply = await answered;
      if ('broken' in reply) throw new WorkerGone(reply.broken);
      let results;
      try {
        results = this.crossing.unpack(reply.message); // Even when cancelled: each message must be read, in order.
      } catch (error) {
        throw new WorkerGone(String(error));
      }
      return this.read(plan, reply.outcome, results);
    } catch (error) {
      if (!(error instanceof WorkerGone)) throw error;
      this.stop(error);
      if (!loopWorkers.failed) console.warn(`[loops] The loop worker failed, so loops cook on the page until a reload: ${error.message}`);
      loopWorkers.failed = true;
      return undefined;
    } finally {
      this.waiting = undefined;
      signal?.removeEventListener('abort', cancel);
    }
  }

  private read(plan: LoopPlan, outcome: LoopOutcome, results: readonly unknown[]): LoopResult | undefined {
    if (outcome.kind === 'refused') return undefined;
    if (outcome.kind !== 'done') return outcome;
    let at = 0;
    return { ...outcome, values: new Map(plan.outputs.map(({ id, ports }) => [id, Object.fromEntries(ports.map(([name]) => [name, results[at++]]))])) };
  }

  private start(): LoopWorkerPort {
    let worker: LoopWorkerPort;
    try {
      worker = loopWorkers.start();
    } catch (error) {
      throw new WorkerGone(String(error));
    }
    const gone = (why: string): void => this.waiting?.reject(new WorkerGone(why));
    worker.onmessage = ({ data }) => this.waiting?.resolve(data);
    worker.onmessageerror = () => gone('a message could not be read');
    worker.onerror = ({ message }) => gone(message || 'it did not load');
    return worker;
  }

  private stop(why: Error): void {
    this.worker?.terminate();
    this.worker = undefined;
    this.crossing = new Crossing();
    this.waiting?.reject(why);
  }
}

/** The graph's worker, made by its first loop that may go; nothing once the graph has closed. */
export function loopThreadOf(graph: GraphHost<Node>): LoopThread | null {
  if (graph.loopThread === null) return null;
  return (graph.loopThread ??= new LoopThread()) as LoopThread;
}
