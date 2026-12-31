/**
 * The loaded graph, layer 4 of 4: one whole run. Select and order the nodes,
 * plan caches and fusion, cook serially or concurrently, then report.
 */
import { type CascadeAbortSignal, type Diagnostic, type JsonValue, type TriggerEvent } from "@cascade/contracts";
import { CascadeRuntimeError, LoopPassError } from "./error.js";
import { immutableMap, snapshot } from "./runtimeValues.js";
import { AutoWriter } from "./autoCache.js";
import { storedNotices } from "./pieceMemory.js";
import type { RunResult, RunTarget } from "./types.js";
import { MutableAbortSignal } from "./runtimeAbort.js";
import { isRemote } from "./runtimePreflight.js";
import type { QueuedTrigger, RuntimeNode } from "./runtimeTypes.js";
import { cooksAlone, graphDependencies, topological } from "./runtimeTopology.js";
import { RuntimeGraphCook } from "./runtimeGraphCook.js";

export abstract class RuntimeGraphRun extends RuntimeGraphCook {

  protected trackRun(
    target: RunTarget,
    signal?: CascadeAbortSignal,
    runId?: string,
    injection?: { nodeId: string; inputName: string; payload?: JsonValue },
    reuse: boolean | "strict" = false,
  ): Promise<RunResult> {
    const running = this.executeRun(target, signal, runId, injection, reuse);
    this.activeRun = running;
    const clear = () => {
      if (this.activeRun === running) this.activeRun = undefined;
    };
    void running.then(clear, clear);
    return running;
  }

  protected async performDispose(): Promise<void> {
    if (this.graphState === "disposed") return;
    this.cancel("Graph disposed");
    try {
      await this.activeRun;
    } catch {
      // API/preflight failures are already exposed to the run caller.
    }
    this.graphState = "disposed";
    this.closeTextures();
    this.listeners.clear();
    this.onDispose();
  }

  protected async executeRun(
    target: RunTarget,
    externalSignal?: CascadeAbortSignal,
    requestedId?: string,
    injection?: { nodeId: string; inputName: string; payload?: JsonValue },
    reuse: boolean | "strict" = false,
  ): Promise<RunResult> {
    this.requireReady();
    const runId = requestedId ?? `run-${this.runCounter++}`;
    const signal = new MutableAbortSignal((diagnostic) =>
      this.host.report(diagnostic),
    );
    this.active = { runId, signal };
    this.noticed.clear();
    this.graphState = "running";
    const startedAt = this.host.now();
    const runDiagnostics: Diagnostic[] = [];
    this.emit({ type: "run:start", runId, target });
    const relay = () =>
      this.cancel(
        typeof externalSignal?.reason === "string"
          ? externalSignal.reason
          : "Cancelled by external signal",
      );
    if (externalSignal?.aborted) relay();
    else externalSignal?.addEventListener("abort", relay, { once: true });
    let executionStarted = false;
    try {
      const selection = injection
        ? {
            reachable: this.triggerReachable(injection.nodeId),
            initial: this.triggerDataAncestors(injection.nodeId),
          }
        : this.runSelection(target);
      const { reachable, initial } = selection;
      this.runReachable = new Set(reachable.map((node) => node.id));
      this.assertPreflight(reachable);
      if (!signal.aborted)
        await Promise.all(
          reachable
            .filter((node) => !this.isRemote(node))
            .map((node) => this.loadExecute(node)),
        );
      executionStarted = true;
      const queue: QueuedTrigger[] = [];
      let sequence = 0;
      const enqueue = (
        nodeId: string,
        inputName: string,
        payload: JsonValue | undefined,
        source: TriggerEvent["source"],
      ) => {
        const event = snapshot<TriggerEvent>({
          id: `${runId}:${sequence}`,
          runId,
          sequence: sequence++,
          ...(payload === undefined
            ? {}
            : { payload: snapshot(payload) as JsonValue }),
          source,
        });
        queue.push({ nodeId, inputName, event });
        this.emit({ type: "trigger:queued", runId, nodeId, inputName, event });
      };
      /**
       * Feedback descendants are removed from the main order: their container
       * runs them, once per step. Leaving them here would cook each of them a
       * second time, out of the loop and with whatever state the last step
       * happened to leave behind — which reads as a simulation that is one step
       * wrong rather than as a scheduling bug.
       */
      const insideLoop = this.loopDescendants();
      const ordered = topological(this.nodes, this.connections).filter(
        (node) => initial.includes(node) && !insideLoop.has(node.id),
      );
      /** Nodes that cooked in this run, for `reuse: "strict"`. */
      const cooked = new Set<string>();
      this.cachePlan = await this.planCaches(ordered);
      const cache = this.host.cache;
      this.autoWriter = cache && this.cachePlan.auto.keys.size
        ? new AutoWriter(cache, (message) => this.host.report({ phase: "run", code: "runtime/auto-cache", message }))
        : undefined;
      this.fusion = this.planFusion(ordered, !!reuse || !!injection);
      const skip = (node: RuntimeNode) =>
        this.cachePlan.cut.has(node.id) ||
        !!reuse &&this.reusable(node) && !(reuse === "strict" && this.feedsFrom(node, cooked));
      const fused = (node: RuntimeNode) => this.fusion.absorbed.has(node.id) || this.fusion.tails.has(node.id);
      if (
        this.execution.concurrency > 1 ||
        ((this.execution.ioLanes ?? 0) > 1 && ordered.some((node) => this.isIoLane(node)))
      )
        await this.cookConcurrently(ordered, runId, signal, enqueue, skip, cooked);
      else
        for (const node of ordered) {
          if (signal.aborted) break;
          if (skip(node)) {
            this.passOver(node, runId);
            continue;
          }
          if (this.fusion.absorbed.has(node.id)) {
            // Cooked by the run's tail: a start and a complete so traces stay whole, no output of its own.
            this.emit({ type: "node:start", runId, nodeId: node.id });
            this.emit({ type: "node:complete", runId, nodeId: node.id });
            cooked.add(node.id);
            continue;
          }
          await this.executeNode(node, runId, signal, {}, enqueue);
          cooked.add(node.id);
          // A fused tail's pixels came off the GPU: never let `reuse` serve them as a libvips cook.
          if (!signal.aborted && !fused(node)) this.noteCook(node);
        }
      if (injection && !signal.aborted)
        enqueue(injection.nodeId, injection.inputName, injection.payload, {
          kind: "external",
        });
      while (queue.length && !signal.aborted) {
        const next = queue.shift()!;
        this.emit({
          type: "trigger:delivered",
          runId,
          nodeId: next.nodeId,
          inputName: next.inputName,
          event: next.event,
        });
        await this.executeNode(
          this.requireNode(next.nodeId),
          runId,
          signal,
          { [next.inputName]: next.event },
          enqueue,
        );
      }
      if (this.autoWriter) {
        // Deferred: the caller saves its outputs meanwhile and waits with settleCacheWrites().
        const draining = this.autoWriter.drain();
        if (this.deferCacheWrites) { draining.catch(() => {}); this.cacheDrains.push(draining); }
        else await draining;
        this.autoWriter = undefined;
      }
      return this.finish(
        runId,
        signal.aborted ? "cancelled" : "completed",
        startedAt,
        runDiagnostics,
      );
    } catch (error) {
      if (!executionStarted && error instanceof CascadeRuntimeError)
        throw error;
      const diagnostic: Diagnostic = {
        phase: "run",
        code: "runtime/execution-failed",
        message: error instanceof Error ? error.message : String(error),
        // The message names a loop's failing node in words; a host marks the node by this id.
        ...(error instanceof LoopPassError ? { path: error.nodeId } : {}),
      };
      runDiagnostics.push(diagnostic);
      this.diagnostics.push(diagnostic);
      this.emit({ type: "diagnostic", runId, diagnostic });
      return this.finish(
        runId,
        signal.aborted ? "cancelled" : "failed",
        startedAt,
        runDiagnostics,
      );
    } finally {
      externalSignal?.removeEventListener("abort", relay);
      if (!this.isDisposed()) this.graphState = "ready";
      this.active = undefined;
    }
  }
  /** A node that does not cook. Its outputs stand, and so does what was said of them; for a cut node the cache hit says it. */
  private passOver(node: RuntimeNode, runId: string): void {
    this.emit({ type: "node:start", runId, nodeId: node.id });
    if (!this.cachePlan.cut.has(node.id)) {
      // It may have cooked in an earlier run and be a hit in this one, whose cut nodes say nothing.
      const hit = this.cachePlan.hits.get(node.id) ?? this.cachePlan.auto.hits.get(node.id);
      if (hit) node.notices = storedNotices(hit.manifest);
      this.tellNotices(runId, node.notices);
    }
    this.emit({ type: "node:complete", runId, nodeId: node.id });
  }
  /**
   * The run's main order with up to `concurrency` nodes cooking at once.
   *
   * Nodes START strictly in topological order: the next node starts once
   * everything it reads has completed and a slot is free, and nothing later
   * in the order overtakes it. So the `node:start` events — and a run trace
   * built from them — come in the same order as a serial run on every run;
   * only completions interleave. A Kahn order puts siblings side by side (the
   * morph's four renders are adjacent), which is where the overlap is.
   *
   * A feedback container, a node with trigger ports and a GPU node cook
   * alone: their state (the carried step, the trigger queue's sequence, one
   * device) is ordered by the serial loop and not worth sharing.
   *
   * On a failure nothing new starts, the nodes already cooking finish, and
   * the failure earliest in the order is the run's, so the message does not
   * depend on which stage happened to answer first.
   */
  protected async cookConcurrently(
    ordered: readonly RuntimeNode[],
    runId: string,
    signal: MutableAbortSignal,
    enqueue: (
      nodeId: string,
      inputName: string,
      payload: JsonValue | undefined,
      source: TriggerEvent["source"],
    ) => void,
    skip: (node: RuntimeNode) => boolean,
    cooked: Set<string>,
  ): Promise<void> {
    const position = new Map(ordered.map((node, index) => [node.id, index]));
    const needs = new Map<string, string[]>();
    for (const dependency of graphDependencies(this.nodes, this.connections)) {
      if (!position.has(dependency.sourceId) || !position.has(dependency.targetId)) continue;
      const list = needs.get(dependency.targetId) ?? [];
      list.push(dependency.sourceId);
      needs.set(dependency.targetId, list);
    }
    // A fused tail reads for the whole run: everything any member reads must have completed.
    for (const [tailId, run] of this.fusion.tails)
      needs.set(tailId, [...new Set(run.flatMap((part) => needs.get(part.nodeId) ?? []))]);
    const done = new Set<string>();
    const running = new Map<string, Promise<void>>();
    const runningIo = new Set<string>();
    const ioLanes = this.execution.ioLanes ?? 0;
    const reportIo = () => this.execution.onIoActive?.(runningIo.size);
    let exclusiveRunning = false;
    let failure: { index: number; error: unknown } | undefined;
    let next = 0;
    for (;;) {
      while (
        !failure &&
        !signal.aborted &&
        !exclusiveRunning &&
        next < ordered.length
      ) {
        const node = ordered[next]!;
        if (!(needs.get(node.id) ?? []).every((id) => done.has(id))) break;
        if (this.fusion.absorbed.has(node.id)) {
          next++;
          this.emit({ type: "node:start", runId, nodeId: node.id });
          this.emit({ type: "node:complete", runId, nodeId: node.id });
          cooked.add(node.id);
          done.add(node.id);
          continue;
        }
        const alone = cooksAlone(node) || this.fusion.tails.has(node.id);
        if (alone && running.size) break;
        // ioBound nodes wait on the network: their own lane limit, so they
        // neither use up nor wait for the CPU lanes.
        const io = this.isIoLane(node);
        if (io ? runningIo.size >= ioLanes : running.size - runningIo.size >= this.execution.concurrency) break;
        next++;
        if (skip(node)) {
          this.passOver(node, runId);
          done.add(node.id);
          continue;
        }
        if (alone) exclusiveRunning = true;
        if (io) {
          runningIo.add(node.id);
          reportIo();
        }
        const index = position.get(node.id)!;
        const task = this.executeNode(node, runId, signal, {}, enqueue).then(
          () => {
            cooked.add(node.id);
            if (!signal.aborted && !this.fusion.tails.has(node.id)) this.noteCook(node);
            done.add(node.id);
          },
          (error: unknown) => {
            if (!failure || index < failure.index) failure = { index, error };
          },
        ).finally(() => {
          running.delete(node.id);
          if (runningIo.delete(node.id)) reportIo();
          if (alone) exclusiveRunning = false;
        });
        running.set(node.id, task);
      }
      if (!running.size) break;
      await Promise.race(running.values());
    }
    if (failure) throw failure.error;
  }
  protected finish(
    runId: string,
    status: RunResult["status"],
    startedAt: number,
    diagnostics: readonly Diagnostic[],
  ): RunResult {
    const finishedAt = this.host.now();
    const outputs = immutableMap(
      this.nodes.map((node) => [node.id, this.getOutputs(node.id)]),
    );
    const result: RunResult = Object.freeze({
      runId,
      status,
      outputs,
      diagnostics: Object.freeze([...diagnostics]),
      timings: Object.freeze({
        startedAt,
        finishedAt,
        durationMs: finishedAt - startedAt,
      }),
    });
    this.emit({ type: "run:complete", result });
    return result;
  }
}
