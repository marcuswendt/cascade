/**
 * The loaded graph, layer 1 of 4: its state, built once at load (connection
 * indexes, boundaries, the animator), and the small reads every later layer
 * shares: node and input lookup, run selection, events, preflight.
 *
 * The graph class in runtime.ts was one 1,650-line class; it is now a chain
 * RuntimeGraphBase -> RuntimeGraphPlan (caches, fusion, feedback) ->
 * RuntimeGraphCook (one node) -> RuntimeGraphRun (a whole run) -> Graph
 * (the public API). Every field lives here, so field initialisers run once
 * and in the original order; the layers above add methods only.
 */
import { type Diagnostic, type NodeExecute } from "@cascade/contracts";
import { CascadeRuntimeError } from "./error.js";
import { immutableMap, misuse, snapshot } from "./runtimeValues.js";
import { PropAnimator } from "./params/index.js";
import { PieceMemory } from "./pieceMemory.js";
import { DEFAULT_FPS, MIN_FRAME } from "./expressions/time.js";
import { NO_GPU_RUNS, type GpuRunPlan } from "./gpuRuns.js";
import { DEFAULT_GRAPH_SEED } from "./seed.js";
import { AutoWriter } from "./autoCache.js";
import { carriesTextures, hasTexturePorts, TextureStore, type RuntimeTextureStore } from "./textures.js";
import type {
  CascadeDocument,
  GraphState,
  RunResult,
  RunTarget,
  RuntimeEvent,
  LoopPass,
  RunOptions,
  RuntimeHost,
  RuntimeValuePolicy,
} from "./types.js";
import { isRemote, preflightDiagnostics } from "./runtimePreflight.js";
import { noCachePlan, SERIAL_EXECUTION } from "./runtimeTypes.js";
import { NOTICE_CODE, type NodeNotice } from "./pieceMemory.js";
import type { ActiveRun, CachePlan, ExecutionOptions, RuntimeConnection, RuntimeNode } from "./runtimeTypes.js";
import { graphBoundaries } from "./runtimeMaterialize.js";
import { cooksAlone, dataDependencies, isGated, loopLayout, nearestLoop, type LoopLayout } from "./runtimeTopology.js";

/**
 * The only preflight code that does not stop a run.
 *
 * A stranded `params` value is a fact about the document: the graph cooks
 * perfectly well on its defaults, which is exactly the problem, and refusing to
 * run is the worse answer. Everything else in the preflight is a reason this
 * host cannot execute this graph — an environment mismatch and a missing
 * capability both mean the cook would fail partway with a worse message.
 */
const RUN_TOLERATED_CODES: ReadonlySet<string> = new Set([
  "runtime/stray-params",
  "runtime/unknown-props",
  "runtime/unchecked-type",
]);

/** A data port's type; a value without a declared port may be anything. */
function portType(port: { readonly kind: string; readonly type?: string } | undefined): string {
  return port?.type ?? "any";
}

export abstract class RuntimeGraphBase {
  protected graphState: GraphState = "ready";
  protected readonly byId: Map<string, RuntimeNode>;
  /** Who owns each node: a box or block, for the loops in this graph. */
  protected readonly loops: LoopLayout;
  protected readonly dataConnectionsByInput: ReadonlyMap<
    string,
    readonly RuntimeConnection[]
  >;
  protected readonly dataConnectionsByNode: ReadonlyMap<
    string,
    readonly RuntimeConnection[]
  >;
  protected readonly connectedInputs: ReadonlySet<string>;
  protected readonly connectedOutputs: ReadonlySet<string>;
  protected readonly listeners = new Set<(event: RuntimeEvent) => void>();
  protected readonly diagnostics: Diagnostic[] = [];
  /** The notices this run has told. */
  protected readonly noticed = new Set<string>();
  protected active?: ActiveRun;
  protected cachePlan: CachePlan = noCachePlan();
  /** The nodes this run may cook. Only these have their executors loaded, so a loop body keeps to them. */
  protected runReachable: ReadonlySet<string> = new Set();
  /** The GPU runs this run fuses; empty unless the host opted in. */
  protected fusion: GpuRunPlan = NO_GPU_RUNS;
  /** Writes the automatic cache entries of the run in progress, as its nodes complete. */
  protected autoWriter: AutoWriter | undefined;
  protected deferCacheWrites = false;
  protected skipHitCones = false;
  protected onLoopPass: RunOptions["onLoopPass"];
  protected showsPiece: RunOptions["showsPiece"];
  /** Counts changes to the clock, the only edit a running graph takes, so a running loop sees that one happened. */
  protected edits = 0;
  protected readonly memory: PieceMemory;
  protected cacheDrains: Promise<void>[] = [];
  protected activeRun?: Promise<RunResult>;
  protected disposal?: Promise<void>;
  protected runCounter = 0;
  protected readonly authoredAnnotations: readonly Readonly<
    Record<string, unknown>
  >[];
  protected readonly graphInputs: ReadonlyMap<string, RuntimeNode>;
  protected readonly graphOutputs: ReadonlyMap<string, RuntimeNode>;
  /**
   * The graph's animated parameters, and the clock they resolve against.
   *
   * The clock is a value the caller sets per run (`run({ frame })`), never one
   * this graph reads: same graph plus same frame gives the same output, which
   * is the only reason a headless render can be trusted.
   */
  protected readonly animator: PropAnimator<RuntimeNode>;
  protected frame = MIN_FRAME;
  protected fps = DEFAULT_FPS;
  /** What happens to a value a node hands over; see `RuntimeValuePolicy`. */
  protected readonly values: RuntimeValuePolicy;
  /** The textures on this graph's wires; absent when no node has a `texture` port. */
  protected readonly textures: RuntimeTextureStore | undefined;
  /** Called when the graph closes: frees its own store, or lets go of the host's. */
  protected readonly closeTextures: () => void;
  constructor(
    protected readonly host: RuntimeHost,
    protected readonly nodes: readonly RuntimeNode[],
    protected readonly connections: readonly RuntimeConnection[],
    protected readonly onDispose: () => void,
    annotations: CascadeDocument["annotations"] = [],
    /** The document's seed; each node's `context.seed` derives from it. */
    protected readonly seed: number = DEFAULT_GRAPH_SEED,
    /** Value policy, concurrency, node scope; see `CreateRuntimeOptions`. */
    protected readonly execution: ExecutionOptions = SERIAL_EXECUTION,
  ) {
    this.values = execution.values;
    this.memory = execution.pieces ?? new PieceMemory();
    this.byId = new Map(nodes.map((node) => [node.id, node]));
    this.loops = loopLayout(nodes, connections);
    this.textures = undefined;
    this.closeTextures = () => {};
    if (nodes.some((node) => hasTexturePorts(node.definition))) {
      if (execution.textures) {
        this.textures = execution.textures;
        this.closeTextures = execution.textures.addRoots(() => this.textureRoots());
      } else {
        const own = new TextureStore({
          roots: () => this.textureRoots(),
          has: (maker) => this.byId.has(maker as string),
          onLost: (makers) => this.emit({ type: "textures:lost", nodeIds: makers as string[] }),
        });
        this.textures = own;
        this.closeTextures = () => own.dispose();
      }
    }
    const byInput = new Map<string, RuntimeConnection[]>();
    const byNode = new Map<string, RuntimeConnection[]>();
    const connectedInputs = new Set<string>();
    const connectedOutputs = new Set<string>();
    for (const connection of connections) {
      connectedInputs.add(
        `${connection.target.nodeId}\0${connection.target.inputName}`,
      );
      connectedOutputs.add(
        `${connection.source.nodeId}\0${connection.source.outputName}`,
      );
      if (connection.kind !== "data") continue;
      const inputKey = `${connection.target.nodeId}\0${connection.target.inputName}`;
      const inputConnections = byInput.get(inputKey) ?? [];
      inputConnections.push(connection);
      byInput.set(inputKey, inputConnections);
      const nodeConnections = byNode.get(connection.target.nodeId) ?? [];
      nodeConnections.push(connection);
      byNode.set(connection.target.nodeId, nodeConnections);
    }
    this.dataConnectionsByInput = new Map(
      [...byInput].map(([key, inputConnections]) => [
        key,
        Object.freeze(
          inputConnections.sort(
            (first, second) =>
              (first.variadicIndex ?? first.order) -
              (second.variadicIndex ?? second.order),
          ),
        ),
      ]),
    );
    this.dataConnectionsByNode = new Map(
      [...byNode].map(([key, nodeConnections]) => [
        key,
        Object.freeze(
          nodeConnections.sort((first, second) => first.order - second.order),
        ),
      ]),
    );
    this.connectedInputs = connectedInputs;
    this.connectedOutputs = connectedOutputs;
    this.graphInputs = graphBoundaries(nodes, "cascade.core.Input", "inputName");
    this.graphOutputs = graphBoundaries(nodes, "cascade.core.Output", "outputName");
    this.authoredAnnotations = Object.freeze(
      annotations.map((annotation) => snapshot(annotation)),
    );
    this.animator = new PropAnimator<RuntimeNode>({
      nodes,
      node: (id) => this.byId.get(id),
      inputNode: (node, index) => {
        const feeding = this.dataConnectionsByNode.get(node.id) ?? [];
        const source = feeding[index]?.source.nodeId;
        return (source ? this.byId.get(source) : undefined) ?? null;
      },
      inputValue: (node, name) => this.dataInputValue(node, name),
      // A failed expression has already fallen back to the stored value, so it
      // is a diagnostic rather than a stopped run — but it is never silent: a
      // parameter that quietly reverts is the hardest fault to see in a
      // hundred rendered frames.
      report: (nodeId, propName, error) =>
        this.reportDiagnostic({
          phase: "run",
          code: "runtime/expression-failed",
          message: `${nodeId}.${propName}: ${error}`,
          path: `${nodeId}.${propName}`,
        }),
    });
    this.animator.setFps(this.fps);
    this.animator.setFrame(this.frame);
    // Resolve once at load, so `inspect()` and a preset applied before any run
    // both see the parameter at the graph's own first frame rather than the
    // number that was last saved.
    this.animator.resolveAll();
  }
  /**
   * Keep a bound prop's STORED value in step with a direct write.
   *
   * A channel or an expression still wins on the next resolve — setting a
   * keyed parameter's value does not delete its keys, in Studio or here — but
   * the value written is the one the parameter falls back to, so dropping it
   * would make a later `clearChannel` reinstate a number nobody chose.
   */
  protected rebind(node: RuntimeNode, propName: string, value: unknown): void {
    const binding = node.bindings[propName];
    if (binding) node.bindings[propName] = { ...binding, value };
  }
  protected reportDiagnostic(diagnostic: Diagnostic): void {
    this.diagnostics.push(diagnostic);
    this.emit({ type: "diagnostic", diagnostic });
  }
  /** Tells listeners each notice once per run. Not kept in `diagnostics`: a failure's message is made from those. */
  protected tellNotices(runId: string, notices: readonly NodeNotice[]): void {
    for (const { node, message } of notices) {
      const said = `${node}\0${message}`;
      if (this.noticed.has(said)) continue;
      this.noticed.add(said);
      this.emit({ type: "diagnostic", runId, diagnostic: { phase: "run", code: NOTICE_CODE, message, path: node } });
    }
  }
  cancel(reason = "Cancelled"): void {
    if (!this.active || this.active.signal.aborted) return;
    this.graphState = "cancelling";
    this.active.reason = reason;
    this.active.signal.abort(reason);
    this.emit({ type: "run:cancel", runId: this.active.runId, reason });
  }
  /**
   * An output value as callers see it. Under `"freeze"` every output was
   * deep-frozen when it was set, so this is the value itself (the snapshot is
   * a lookup); under `"trust"` it is handed out as the producer made it.
   */
  protected expose(value: unknown): unknown {
    return this.values === "trust" ? value : snapshot(value);
  }
  getOutputs(nodeId: string): ReadonlyMap<string, unknown> {
    return immutableMap(
      [...this.requireNode(nodeId).outputs].map(([name, value]) => [
        name,
        this.expose(value),
      ]),
    );
  }
  /** What the unfused cook of `node` would see on input `name`. */
  protected inputValue(node: RuntimeNode, name: string): unknown {
    const connection = (this.dataConnectionsByInput.get(`${node.id}\0${name}`) ?? [])[0];
    return connection ? this.requireNode(connection.source.nodeId).outputs.get(connection.source.outputName) : node.inputs[name];
  }
  /** Counted against the I/O lanes: `ioBound`, I/O lanes configured, and not a node that cooks alone. */
  protected isIoLane(node: RuntimeNode): boolean {
    return (this.execution.ioLanes ?? 0) > 0 && node.definition.ioBound === true && !cooksAlone(node);
  }
  protected preflightDiagnostics(nodes: readonly RuntimeNode[]): readonly Diagnostic[] {
    return preflightDiagnostics({ host: this.host, byId: this.byId, dataConnectionsByInput: this.dataConnectionsByInput }, nodes);
  }
  protected assertPreflight(nodes: readonly RuntimeNode[]): void {
    const [first] = this.preflightDiagnostics(nodes).filter(
      (diagnostic) => !RUN_TOLERATED_CODES.has(diagnostic.code),
    );
    if (first) throw new CascadeRuntimeError(first.code, [first]);
  }
  protected isRemote(node: RuntimeNode): boolean {
    return isRemote(this.host, node);
  }
  protected async loadExecute(node: RuntimeNode): Promise<void> {
    node.execute ??= (await node.registration.loadExecute(
      this.host.environment,
    )) as NodeExecute;
  }
  protected runSelection(target: RunTarget): {
    readonly reachable: RuntimeNode[];
    readonly initial: RuntimeNode[];
  } {
    if (target.kind === "all") {
      const gatedDataDescendants = this.gatedDataDescendants();
      const initial = this.nodes.filter(
        (node) => !isGated(node) && !gatedDataDescendants.has(node.id),
      );
      const ids = new Set(initial.map((node) => node.id));
      let changed = true;
      while (changed) {
        changed = false;
        for (const connection of this.connections) {
          if (
            connection.kind === "trigger" &&
            ids.has(connection.source.nodeId) &&
            !ids.has(connection.target.nodeId)
          ) {
            ids.add(connection.target.nodeId);
            for (const dependency of this.dataClosure(connection.target.nodeId))
              ids.add(dependency.id);
            changed = true;
          }
        }
      }
      return {
        initial,
        reachable: this.nodes.filter((node) => ids.has(node.id)),
      };
    }
    const root = this.requireNode(target.nodeId);
    if (
      target.kind === "output" &&
      !root.definition.outputs?.[target.outputName]
    )
      misuse(
        "runtime/invalid-target",
        `Unknown output ${target.nodeId}.${target.outputName}`,
      );
    let reachable = this.dataClosure(root.id);
    // A node inside a loop cooks through that loop: the loop's closure joins the
    // target's, so the loop runs its body and the target's value is the last pass's.
    for (let loop = nearestLoop(root, this.loops); loop; loop = nearestLoop(loop, this.loops)) {
      const seen = new Set(reachable.map((node) => node.id));
      reachable = [...reachable, ...this.dataClosure(loop.id).filter((node) => !seen.has(node.id))];
    }
    if (reachable.some(isGated))
      misuse(
        "runtime/invalid-target",
        `Target ${root.id} depends on a trigger event`,
      );
    return { reachable, initial: reachable };
  }
  protected dataClosure(nodeId: string): RuntimeNode[] {
    const ids = new Set([nodeId]);
    const dependencies = dataDependencies(this.nodes, this.connections);
    let changed = true;
    while (changed) {
      changed = false;
      for (const dependency of dependencies)
        if (
          ids.has(dependency.targetId) &&
          !ids.has(dependency.sourceId)
        ) {
          ids.add(dependency.sourceId);
          changed = true;
        }
    }
    return this.nodes.filter((node) => ids.has(node.id));
  }
  protected gatedDataDescendants(): ReadonlySet<string> {
    const outgoing = new Map<string, string[]>();
    for (const dependency of dataDependencies(this.nodes, this.connections)) {
      const targets = outgoing.get(dependency.sourceId) ?? [];
      targets.push(dependency.targetId);
      outgoing.set(dependency.sourceId, targets);
    }
    const queue = this.nodes.filter(isGated).map((node) => node.id);
    const descendants = new Set(queue);
    let queueIndex = 0;
    while (queueIndex < queue.length) {
      for (const targetId of outgoing.get(queue[queueIndex++]) ?? []) {
        if (descendants.has(targetId)) continue;
        descendants.add(targetId);
        queue.push(targetId);
      }
    }
    return descendants;
  }
  protected triggerDataAncestors(nodeId: string): RuntimeNode[] {
    const dependencies = this.dataClosure(nodeId).filter(
      (node) => node.id !== nodeId,
    );
    if (dependencies.some(isGated))
      misuse(
        "runtime/invalid-target",
        `Trigger target ${nodeId} depends on another trigger event`,
      );
    return dependencies;
  }
  protected triggerReachable(nodeId: string): RuntimeNode[] {
    const ids = new Set([this.requireNode(nodeId).id]);
    const dependencies = dataDependencies(this.nodes, this.connections);
    let changed = true;
    while (changed) {
      changed = false;
      for (const connection of this.connections) {
        if (
          connection.kind === "trigger" &&
          ids.has(connection.source.nodeId) &&
          !ids.has(connection.target.nodeId)
        ) {
          ids.add(connection.target.nodeId);
          changed = true;
        }
      }
      for (const dependency of dependencies)
        if (
          ids.has(dependency.targetId) &&
          !ids.has(dependency.sourceId)
        ) {
          ids.add(dependency.sourceId);
          changed = true;
        }
    }
    return this.nodes.filter((node) => ids.has(node.id));
  }
  protected emit(event: RuntimeEvent): void {
    for (const listener of [...this.listeners])
      try {
        listener(event);
      } catch (error) {
        this.host.report({
          phase: "event",
          code: "runtime/listener-failed",
          message: error instanceof Error ? error.message : String(error),
        });
      }
  }
  /** Tells the host a loop finished a pass; its failure is not the loop's. */
  protected passDone(pass: LoopPass): void {
    try {
      this.onLoopPass?.(pass);
    } catch (error) {
      this.host.report({
        phase: "event",
        code: "runtime/listener-failed",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  protected requireReady(): void {
    if (this.graphState !== "ready")
      misuse("runtime/invalid-state", `Graph is ${this.graphState}`);
  }
  protected isDisposed(): boolean {
    return this.graphState === "disposed";
  }
  /**
   * The state a feedback container is carrying, while it is running.
   *
   * Runtime state on the instance rather than on the node, because it is alive
   * only during one container's loop and a node's `outputs` map is the graph's
   * result — putting a half-finished step in there would make a partially
   * simulated value readable by anything that inspects outputs mid-run.
   *
   * Keyed by container id so nested feedback works: an outer loop's carried
   * state survives an inner loop running to completion inside one of its steps.
   */
  protected readonly feedbackState = new Map<
    string,
    { readonly value: unknown; readonly step: number; readonly steps: number; readonly history: readonly unknown[] }
  >();

  /**
   * The piece a For Each box is cooking now, keyed by box id. Set for one pass
   * and removed after; a `cascade.geo.Piece` inside the box reads it, the same
   * way a `Previous` reads `feedbackState`. Nothing else reads it.
   */
  protected readonly pieceState = new Map<
    string,
    { readonly value: unknown; readonly index: number; readonly count: number }
  >();
  /** The piece results a For Each box has so far, keyed by box id. Kept until it has published, so none is recycled first. */
  protected readonly pieceResults = new Map<string, unknown[]>();

  /** Every value a node can still read: outputs, typed inputs, and what a running loop carries. */
  private *textureRoots(): Iterable<unknown> {
    for (const node of this.nodes) {
      yield* this.wiredTextures(node);
      for (const [name, value] of Object.entries(node.inputs))
        if (carriesTextures(portType(node.definition.inputs?.[name]))) yield value;
    }
    for (const state of this.feedbackState.values()) {
      yield state.value;
      // Item by item: `texturesIn` remembers a container, and this array still grows.
      yield* state.history;
    }
    for (const results of this.pieceResults.values()) yield* results;
  }
  /** The outputs of `node` that may hold a texture. */
  protected *wiredTextures(node: RuntimeNode): Iterable<unknown> {
    for (const [name, value] of node.outputs)
      if (carriesTextures(portType(node.definition.outputs?.[name]))) yield value;
  }

  protected requireNode(id: string): RuntimeNode {
    const node = this.byId.get(id);
    if (!node) misuse("runtime/node-not-found", `Unknown node ${id}`);
    return node;
  }
  protected dataInputValue(node: RuntimeNode, inputName: string): unknown {
    const connection = this.connections.find(
      (item) =>
        item.kind === "data" &&
        item.target.nodeId === node.id &&
        item.target.inputName === inputName,
    );
    return connection
      ? this.requireNode(connection.source.nodeId).outputs.get(
          connection.source.outputName,
        )
      : node.inputs[inputName];
  }
}
