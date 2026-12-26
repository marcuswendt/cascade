import type { GraphHost, NodeCookScheduler } from './graphHost.js';
import type { Node } from './Node.js';
import { loopMembers, loopOwner, orderedNeighbours } from './loopBoxes.js';

export type CookPhase = 'idle' | 'scheduled' | 'cooking';

export interface CookStatus {
  phase: CookPhase;
  total: number;
  completed: number;
  currentNode: Node | null;
  startedAt: number | null;
  elapsed: number;
  /**
   * Which pass of this run the scheduler is on, from 1.
   *
   * `run()` loops while `rerunRequested`, which is set both by a flush arriving
   * mid-run and by a node going stale during its own cook. So under sustained
   * invalidation the loop does not exit and `phase` stays `cooking`
   * indefinitely — measured 2026-09-09 by a sketch agent as a cook that sat
   * in `cooking` for over sixty seconds while the graph re-invalidated at exact
   * eight-second intervals.
   *
   * That is not a hang and there is no missing timeout: `Node.executionTimeout`
   * is 30 s and every individual node completed. It is roughly fifteen
   * successive passes, and `elapsed` resets on each one — so from the outside a
   * livelock and one slow cook produce the same reading. This is the number
   * that separates them, which is the whole reason it exists.
   */
  pass: number;
  /**
   * Cooks abandoned in this run because a newer edit invalidated them while
   * they were running. Each one is a stage that stopped costing anything the
   * moment it was superseded — its Python request withdrawn, its result never
   * applied — rather than one the next edit waited behind.
   */
  superseded?: number;
  /**
   * Nodes skipped in this run by early cutoff: stale only because something
   * upstream re-cooked, and every input came back identical.
   */
  cutOff?: number;
}

/** See `COOK_SIGNAL_KEY` in `cascade/stage`: the same key, duplicated rather
 *  than imported because core must not depend on the server runtime. */
const COOK_SIGNAL_KEY = '__cascadeCookSignal';

type CookListener = (status: Readonly<CookStatus>) => void;

/**
 * Coalesces invalidations and executes only the affected nodes. Node owns the
 * per-node state; this class owns ordering and graph-level progress.
 */
export class CookScheduler implements NodeCookScheduler<Node> {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private activeRun: Promise<void> | null = null;
  private rerunRequested = false;
  private listeners = new Set<CookListener>();
  private idleResolvers = new Set<() => void>();
  private backgroundAbort: AbortController | null = null;
  /** Set when something is invalidated while a run is active: the pass in
   *  progress stops after the node it is on, so the edit is cooked next rather
   *  than after everything that happened to be queued before it. */
  private invalidatedDuringRun = false;
  /** Nodes on display, by id, counted because two Viewers can show one node. */
  private watched = new Map<string, number>();
  private _status: CookStatus = {
    phase: 'idle',
    pass: 0,
    superseded: 0,
    total: 0,
    completed: 0,
    currentNode: null,
    startedAt: null,
    elapsed: 0
  };

  constructor(private readonly graph: GraphHost<Node>, readonly debounceMs = 50) {}

  get status(): Readonly<CookStatus> {
    return this._status;
  }

  get isRunning(): boolean {
    return this.activeRun !== null;
  }

  subscribe(listener: CookListener): () => void {
    this.listeners.add(listener);
    listener(this._status);
    return () => this.listeners.delete(listener);
  }

  /**
   * Declare that a node is on display, so it and everything it depends on cook
   * before anything else in a pass. Returns the release.
   *
   * Viewer-first order: a pass used to run strictly in topological order, so a
   * sink nobody was looking at (an export, a plot plan) could sit in front of
   * the node on screen. With a node watched, its upstream closure goes first
   * and the unwatched remainder runs after it in the same pass, still in
   * topological order. The closure is upstream-closed, so the order stays
   * valid. With nothing watched — the CLI, a test, cook-all — nothing changes.
   */
  watch(node: Node): () => void {
    const id = node.id;
    this.watched.set(id, (this.watched.get(id) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const count = (this.watched.get(id) ?? 1) - 1;
      if (count <= 0) this.watched.delete(id);
      else this.watched.set(id, count);
    };
  }

  /** The ids of nodes currently on display. */
  get watchedNodeIds(): ReadonlySet<string> {
    return new Set(this.watched.keys());
  }

  /** @internal Called by Node whenever its sole cook state changes. */
  notifyNodeStateChange(): void {
    this.emit();
  }

  /** Above zero while the frame is moving: invalidations then are time, not an edit. */
  private timeChanges = 0;
  private editListeners = new Set<() => void>();

  /**
   * Calls `listener` on every invalidation that is not the frame moving: a
   * parameter, a connection, a node. The Timeline's frame cache clears on it.
   */
  onEdit(listener: () => void): () => void {
    this.editListeners.add(listener);
    return () => this.editListeners.delete(listener);
  }

  /** What a person looks at changed, though nothing cooked: viewers read again, and kept frames are old. */
  viewChanged(): void {
    for (const listener of this.editListeners) listener();
    this.emit();
  }

  /** Runs `mark` with the invalidations it makes counted as time, not edits. */
  duringTimeChange(mark: () => void): void {
    this.timeChanges += 1;
    try { mark(); } finally { this.timeChanges -= 1; }
  }

  markStale(node: Node, origin: 'self' | 'upstream' = 'self'): void {
    if (this.timeChanges === 0) for (const listener of this.editListeners) listener();
    // The node the invalidation starts at always cooks; the ones it reaches
    // downstream may be cut off if their inputs come back unchanged.
    if (origin === 'self') {
      node.markSelfDirty();
      // An edit inside a loop box is an edit to the box, which cooks it.
      loopOwner(node)?.markSelfDirty();
    }
    const visited = new Set<string>();
    const visit = (candidate: Node): void => {
      if (visited.has(candidate.id)) return;
      visited.add(candidate.id);
      if (candidate.cookState !== 'stale') candidate.invalidateCook();
      // A loop box and its contents cook as one, so they go stale as one.
      const owner = loopOwner(candidate);
      if (owner) visit(owner);
      else for (const member of loopMembers(candidate)) visit(member);
      for (const output of candidate.outputs) {
        for (const connection of output.connections) {
          const downstream = this.graph.getNode(connection.to.nodeId);
          if (downstream) visit(downstream);
        }
      }
    };
    visit(node);
    if (this.activeRun) this.invalidatedDuringRun = true;

    // Nodes can become dirty while their constructors are still declaring
    // ports. Do not start graph work until the node has actually been added.
    if (this.graph.getNode(node.id) === node) this.schedule();
  }

  markDownstreamStale(node: Node): void {
    for (const output of node.outputs) {
      for (const connection of output.connections) {
        const downstream = this.graph.getNode(connection.to.nodeId);
        if (downstream) this.markStale(downstream, 'upstream');
      }
    }
  }

  schedule(): void {
    // Interactive work arriving is the whole reason the background lane can be
    // preempted, and it is preempted here rather than when the run starts:
    // between `schedule` and the debounce firing there is a whole 50 ms in
    // which a background render would otherwise keep the CPU.
    this.preemptBackground('interactive work arrived');
    if (this.activeRun) {
      this.rerunRequested = true;
      return;
    }
    if (this.timer) clearTimeout(this.timer);
    const total = this.graph.nodes.filter(node => (node.cookState === 'stale' || node.cookState === 'queued') && !loopOwner(node)).length;
    this.setStatus({ phase: 'scheduled', total, completed: 0, currentNode: null, pass: 0, superseded: 0, startedAt: null, elapsed: 0 });
    this.timer = setTimeout(() => {
      this.timer = null;
      // Nobody awaits a debounced cook, so a throw here (a cycle forced past
      // validation) would be an unhandled rejection: report it and go idle.
      this.flushScheduled().catch(error => {
        console.warn('[CookScheduler] scheduled cook failed:', error instanceof Error ? error.message : error);
        this.setStatus({ phase: 'idle', total: 0, completed: 0, currentNode: null, pass: 0, superseded: 0, startedAt: null, elapsed: 0 });
      });
    }, this.debounceMs);
  }

  async flush(entryNode?: Node): Promise<void> {
    await this.flushInternal(entryNode, true);
  }

  private async flushScheduled(): Promise<void> {
    await this.flushInternal(undefined, false);
  }

  private async flushInternal(entryNode: Node | undefined, retryErrors: boolean): Promise<void> {
    this.preemptBackground('interactive work arrived');
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (retryErrors) this.prepareErrorRetry(entryNode);
    if (this.activeRun) {
      this.rerunRequested = true;
      await this.activeRun;
      return;
    }

    this.activeRun = this.run(entryNode).finally(() => {
      this.activeRun = null;
    });
    await this.activeRun;
  }

  /** Explicit execution retries failed nodes once; debounced invalidation does not. */
  private prepareErrorRetry(entryNode?: Node): void {
    const allowed = entryNode ? this.collectDownstream(entryNode) : null;
    for (const node of this.graph.nodes) {
      if (node.cookState === 'error' && (!allowed || allowed.has(node.id))) {
        node.invalidateCook();
      }
    }
  }

  async whenIdle(): Promise<void> {
    if (!this.activeRun && !this.timer) return;
    await new Promise<void>(resolve => this.idleResolvers.add(resolve));
  }

  dispose(): void {
    this.preemptBackground('the graph went away');
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.listeners.clear();
    for (const resolve of this.idleResolvers) resolve();
    this.idleResolvers.clear();
  }

  private async run(entryNode?: Node): Promise<void> {
    let restrictTo = entryNode ? this.collectDownstream(entryNode) : null;
    let pass = 0;
    let supersededCount = 0;
    let cutOffCount = 0;

    do {
      this.rerunRequested = false;
      this.invalidatedDuringRun = false;
      const stale = this.graph.nodes.filter(node =>
        (node.cookState === 'stale' || node.cookState === 'queued') &&
        (!restrictTo || restrictTo.has(node.id)) &&
        // The box around it cooks it, and settles it.
        !loopOwner(node)
      );
      restrictTo = null;

      if (stale.length === 0) break;
      const staleIds = new Set(stale.map(node => node.id));
      const ordered = this.graph.getTopologicalOrder()
        .map(id => this.graph.getNode(id))
        .filter((node): node is Node => !!node && staleIds.has(node.id));
      const orderedIds = new Set(ordered.map(node => node.id));
      for (const node of stale) if (!orderedIds.has(node.id)) ordered.push(node);
      this.viewerFirst(ordered);

      for (const node of ordered) node.setCookState('queued');
      const startedAt = performance.now();
      pass += 1;
      this.setStatus({
        phase: 'cooking',
        total: ordered.length,
        completed: 0,
        currentNode: null,
        pass,
        superseded: supersededCount,
        startedAt,
        elapsed: 0
      });

      const blocked = new Set<string>();
      /**
       * Nodes a loaded file wires an input to, whose edge has not bound yet.
       *
       * Read once per pass rather than per node: it shrinks as ports appear,
       * and a node that becomes ready mid-pass is picked up by the next one —
       * which is already how this loop handles everything else.
       */
      const notReady = this.graph.pendingConnectionTargets();
      let superseded = false;
      for (const node of ordered) {
        /**
         * An input that is about to be connected is not an input that is
         * missing, and cooking it anyway is what produced permanent false
         * errors in the log — a node throwing its own "nothing wired to my
         * image input" during the load warm-up, then succeeding on a later
         * pass while the log kept the throw forever.
         *
         * Skipped as *blocked* rather than errored, so everything downstream
         * waits with it instead of each node discovering the same missing
         * input for itself.
         */
        if (notReady.has(node.id) || loopMembers(node).some(member => notReady.has(member.id))) {
          node.setCookState('stale');
          blocked.add(node.id);
          this.setStatus({
            ...this._status,
            completed: this._status.completed + 1,
            currentNode: null,
            elapsed: performance.now() - startedAt
          });
          continue;
        }
        const upstreamBlocked = orderedNeighbours(this.graph, node, 'upstream').some(source =>
          staleIds.has(source.id) && (blocked.has(source.id) || source.cookState === 'error')
        );
        // A faulty loop block cooks nothing, so it says so without waiting.
        if (upstreamBlocked && !node.loopBlocks?.faults.has(node)) {
          node.setCookState('stale');
          blocked.add(node.id);
          this.setStatus({
            ...this._status,
            completed: this._status.completed + 1,
            currentNode: null,
            elapsed: performance.now() - startedAt
          });
          continue;
        }

        if (node.canSkipCook()) {
          node.skipCook();
          cutOffCount += 1;
          this.setStatus({
            ...this._status,
            completed: this._status.completed + 1,
            currentNode: null,
            cutOff: cutOffCount,
            elapsed: performance.now() - startedAt
          });
          continue;
        }

        node.setCookState('cooking');
        this.setStatus({ ...this._status, currentNode: node, elapsed: performance.now() - startedAt });
        await this.executeInteractive(node);
        if (node.cookState === 'error') blocked.add(node.id);
        if (node.cookState === 'stale') {
          blocked.add(node.id);
          superseded = true;
          supersededCount += 1;
        }
        this.setStatus({
          ...this._status,
          completed: this._status.completed + 1,
          currentNode: null,
          superseded: supersededCount,
          elapsed: performance.now() - startedAt
        });
        /**
         * Cancel-and-supersede. An edit arriving mid-pass has already aborted
         * whatever it invalidated (`invalidateCook` aborts the cook's signal,
         * which withdraws its stage request), and here the pass itself yields:
         * the next pass re-reads the topological order and starts from the
         * edited node, instead of finishing a queue the edit has overtaken.
         * Nodes left `queued` are picked up by that pass; nothing is lost.
         */
        if (this.invalidatedDuringRun) {
          this.rerunRequested = true;
          break;
        }
      }
      if (superseded) this.rerunRequested = true;
    } while (this.rerunRequested);

    this.setStatus({ phase: 'idle', total: 0, completed: 0, currentNode: null, pass: 0, superseded: 0, startedAt: null, elapsed: 0 });
    for (const resolve of this.idleResolvers) resolve();
    this.idleResolvers.clear();
  }

  /**
   * Cook one node with its signal published as the ambient cook signal, so a
   * stage it starts can be withdrawn when the cook is superseded even if the
   * node never passes `context.signal` along. Safe as a single global because
   * this lane runs one node at a time; restored rather than cleared in case a
   * host nests a run.
   */
  private async executeInteractive(node: Node): Promise<void> {
    const globals = globalThis as Record<string, unknown>;
    const previous = globals[COOK_SIGNAL_KEY];
    const read = () => node.inFlightCookSignal;
    globals[COOK_SIGNAL_KEY] = read;
    try {
      await node.execute();
    } finally {
      if (globals[COOK_SIGNAL_KEY] === read) globals[COOK_SIGNAL_KEY] = previous;
    }
  }

  // ============ The background lane ============

  /**
   * Work that must never delay the thing being looked at.
   *
   * Marcus's rule for an auto-updating series, 2026-09-09: *"i want the series
   * to auto-update ... however the single live node has priority."* That cannot
   * be expressed in the interactive queue, which is one FIFO with no priority
   * in it — measured by a sketch agent as 91 of 91 downstream cooks queued
   * behind their upstream with zero overlap and nothing ever superseded. A
   * series auto-updating through that queue would sit in front of the next
   * edit: twelve instances at ~220 ms each is 2.6 seconds between Marcus and
   * the slider he is dragging.
   *
   * So background is a second lane with three properties, and all three are
   * load-bearing:
   *
   *   - it **starts only when the graph is quiet** — `phase === 'idle'` plus a
   *     settling interval, because otherwise a drag becomes a chain of
   *     started-and-cancelled passes, which is worse than not starting;
   *   - it is **abandoned the moment interactive work arrives**, at `schedule`
   *     rather than at the run, so the debounce window is not spent on it;
   *   - it is abandoned **through a signal the work can see**, so an expensive
   *     task can bail before committing rather than after. That is the fault
   *     this lane exists to avoid rather than relocate: an abandoned cook on
   *     `cloud-volumes` had already encoded and uploaded a 1.55 MB PNG before
   *     anything noticed it was superseded.
   *
   * **The trap for whoever builds the first client.** Mutating the graph from
   * inside a background task — which is what applying a parameter set does —
   * reaches `markStale`, and `markStale` calls `schedule`, which preempts the
   * background lane. A task that invalidates the graph therefore cancels
   * itself. The way out is to drive nodes directly rather than through the
   * interactive queue, not to weaken the preemption; the preemption is the
   * only thing making the lane honest.
   */
  async runBackground(
    task: (signal: AbortSignal) => Promise<void>,
    options: { readonly settleMs?: number } = {},
  ): Promise<'completed' | 'preempted'> {
    this.preemptBackground('superseded by a newer background task');
    await this.whenSettled(options.settleMs ?? this.debounceMs * 4);

    const abort = new AbortController();
    this.backgroundAbort = abort;
    try {
      await task(abort.signal);
      return abort.signal.aborted ? 'preempted' : 'completed';
    } finally {
      if (this.backgroundAbort === abort) this.backgroundAbort = null;
    }
  }

  /** Whether background work is in flight. Distinct from `isRunning`, which is
   *  the interactive lane — a panel showing one as the other would report the
   *  series as though Marcus's own edit were still cooking. */
  get isRunningBackground(): boolean {
    return this.backgroundAbort !== null;
  }

  /** @internal Abandon the background lane. Public so a client can stand down
   *  without waiting for an invalidation to do it. */
  preemptBackground(reason: string): void {
    const abort = this.backgroundAbort;
    if (!abort) return;
    this.backgroundAbort = null;
    if (!abort.signal.aborted) abort.abort(new Error(reason));
  }

  /**
   * Resolve once the graph has been idle for `settleMs` without interruption.
   *
   * Deliberately not `whenIdle()` plus a timer: `whenIdle` resolves the instant
   * the queue drains, and a drag drains it between every keystroke. The
   * settling interval is what turns *momentarily idle* into *finished*, and it
   * restarts whenever work reappears — so under sustained invalidation this
   * never resolves, which is correct. Background work has no business starting
   * while the graph is still moving.
   */
  private whenSettled(settleMs: number): Promise<void> {
    return new Promise<void>(resolve => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const stop = this.subscribe(status => {
        if (status.phase === 'idle') {
          if (timer === null) {
            timer = setTimeout(() => {
              stop();
              resolve();
            }, settleMs);
          }
          return;
        }
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
      });
    });
  }

  /** Stable-partition `ordered` in place: what a watched node needs, first. */
  private viewerFirst(ordered: Node[]): void {
    if (this.watched.size === 0) return;
    const needed = new Set<string>();
    const visit = (id: string): void => {
      if (needed.has(id)) return;
      const node = this.graph.getNode(id);
      if (!node) return;
      needed.add(id);
      for (const source of orderedNeighbours(this.graph, node, 'upstream')) visit(source.id);
    };
    for (const id of this.watched.keys()) {
      const node = this.graph.getNode(id);
      visit(node ? (loopOwner(node) ?? node).id : id);
    }
    if (needed.size === 0) return;
    const first = ordered.filter(node => needed.has(node.id));
    if (first.length === 0 || first.length === ordered.length) return;
    const rest = ordered.filter(node => !needed.has(node.id));
    ordered.splice(0, ordered.length, ...first, ...rest);
  }

  private collectDownstream(entryNode: Node): Set<string> {
    const result = new Set<string>();
    const visit = (node: Node): void => {
      if (result.has(node.id)) return;
      result.add(node.id);
      for (const member of loopMembers(node)) result.add(member.id);
      for (const downstream of orderedNeighbours(this.graph, node, 'downstream')) visit(downstream);
    };
    visit(loopOwner(entryNode) ?? entryNode);
    return result;
  }

  private setStatus(status: CookStatus): void {
    this._status = Object.freeze(status);
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) listener(this._status);
  }
}
