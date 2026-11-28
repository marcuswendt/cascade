import {
  selectBundleFields,
  validateNodeDefinition,
  type CascadeAbortSignal,
  type Diagnostic,
  type JsonValue,
  type NodeCapabilityName,
  type NodeExecute,
  type TriggerEvent,
} from "@cascade/contracts";
import { CascadeRuntimeError } from "./error.js";
import {
  immutableMap,
  misuse,
  outputValue,
  runtimeError,
  runtimeValue,
  sameJson,
  sameValues,
  settle,
  snapshot,
} from "./runtimeValues.js";
export { runtimeValueCopies } from "./runtimeValues.js";
import { builtinNodeRegistrations } from "./builtins/index.js";
import { PropAnimator } from "./params/index.js";
import { DEFAULT_FPS, MIN_FRAME } from "./expressions/time.js";
import { gpuLimitShortfall, isGpuHost } from "./gpu.js";
import { NO_GPU_RUNS, planGpuRuns, type GpuRunPlan } from "./gpuRuns.js";
import { DEFAULT_GRAPH_SEED, graphSeed, nodeSeed, seededRandom } from "./seed.js";
import { CACHE_MODULE, exclusiveCone, keyCaches } from "./nodeCache.js";
import type { CacheKeyInfo, CacheNodeView } from "./nodeCache.js";
import { AutoWriter, callsStage, isBoundaryModule, planAutoCache, pureCapabilities } from "./autoCache.js";
import type {
  CascadeDocument,
  CascadePreset,
  CascadeRuntime,
  CreateRuntimeOptions,
  GraphInspection,
  GraphState,
  LoadedCascadeGraph,
  NodeInspection,
  NodeRegistration,
  RunOptions,
  RunResult,
  RunTarget,
  RuntimeEvent,
  RuntimeHost,
  RuntimeValuePolicy,
} from "./types.js";
import { MutableAbortSignal, bindShellToRun } from "./runtimeAbort.js";
import { isRemote, preflightDiagnostics } from "./runtimePreflight.js";
import { noCachePlan, SERIAL_EXECUTION } from "./runtimeTypes.js";
import type {
  ActiveRun,
  CachePlan,
  ExecutionOptions,
  QueuedTrigger,
  RuntimeConnection,
  RuntimeNode,
} from "./runtimeTypes.js";
import {
  boundaryInspection,
  graphBoundaries,
  isStructuralProp,
  materialize,
  materializeConnection,
  snapshotRegistration,
  specializeCoreRegistration,
  validateCardinality,
  validateHierarchy,
} from "./runtimeMaterialize.js";
import {
  cooksAlone,
  dataDependencies,
  graphDependencies,
  integerProp,
  isGated,
  readsBundleFields,
  topological,
  validateTopology,
} from "./runtimeTopology.js";

/**
 * Preflight codes that describe something other than "this graph cannot run
 * here", so `run` proceeds and a checker reports them as warnings.
 *
 * False positives are worse than blindness: a validator that cries wolf gets
 * ignored, and then it is no better than the one that saw nothing. So the line
 * is drawn at what the diagnostic is about.
 *
 * `preflight-environment` is about the checker's reach — a node saying
 * `runsOn: 'browser'` claims nothing about the CLI and is not defective
 * because somebody validated it from a terminal.
 *
 * `stray-params` is about the document — values were lost on the way in, which
 * is worth saying loudly and is not a reason to refuse to run: a graph with a
 * leftover `params` array runs perfectly well on its defaults, which is
 * precisely the problem.
 *
 * It was briefly an error, and Marcus reverted that on 2026-09-08 with the
 * evidence that decides it: while converting sixty-two nodes across four
 * sketches, every one of them was a mixed graph for most of the day, and as an
 * error an unconverted or half-converted sketch **stops validating at all** —
 * which is the one thing you need while converting it. The warning is the
 * conversion checklist; as an error it is a locked door on the room you are
 * working in.
 *
 * The fair case for the error was that the warning never fired, and that was
 * true: `check` bailed on dynamic modules before preflight ran. The fix for
 * that was the reporting *order*, not the severity.
 *
 * This set lives here rather than in the CLI because both paths read it, and a
 * duplicated copy is what let `validate` and `check` pass graphs `run` then
 * rejected.
 *
 * **It classifies a static check, and it is not the run gate.** Those are
 * different questions and conflating them was a real bug of mine, caught by
 * Codex's own comment on 2026-09-08: *execution is stricter.* A server run must
 * still refuse a browser node — you cannot cook WebGPU headlessly, so tolerating
 * it means executing and failing on an undefined capability instead of saying
 * why. What a static check downgrades is the *checker's reach*; what a run
 * tolerates is much narrower. See `RUN_TOLERATED_CODES`.
 */
export const PREFLIGHT_WARNING_CODES: ReadonlySet<string> = new Set([
  "runtime/preflight-environment",
  "runtime/stray-params",
  "runtime/unknown-props",
]);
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
]);
export function createRuntime(options: CreateRuntimeOptions): CascadeRuntime {
  return new Runtime(
    options.host,
    [...builtinNodeRegistrations, ...(options.nodes ?? [])],
    {
      values: options.values === "trust" ? "trust" : "freeze",
      concurrency: Math.max(1, Math.floor(Number(options.concurrency ?? 1)) || 1),
      ...(options.ioLanes ? { ioLanes: Math.max(1, Math.floor(Number(options.ioLanes)) || 1) } : {}),
      ...(options.onIoActive ? { onIoActive: options.onIoActive } : {}),
      ...(options.nodeScope ? { nodeScope: options.nodeScope } : {}),
      ...(options.gpuRuns ? { gpuRuns: options.gpuRuns } : {}),
    },
  );
}

class Runtime implements CascadeRuntime {
  private readonly registrations = new Map<string, NodeRegistration>();
  private readonly graphs = new Set<Graph>();
  private sealed = false;
  private disposed = false;
  constructor(
    private readonly host: RuntimeHost,
    registrations: readonly NodeRegistration[],
    private readonly execution: ExecutionOptions = SERIAL_EXECUTION,
  ) {
    for (const registration of registrations) this.registerNode(registration);
  }
  registerNode(registration: NodeRegistration): void {
    if (this.sealed || this.disposed)
      misuse(
        "runtime/registry-sealed",
        "Node registrations are sealed after the first load",
      );
    if (this.registrations.has(registration.moduleId))
      misuse(
        "runtime/duplicate-registration",
        `Duplicate registration ${registration.moduleId}`,
      );
    this.registrations.set(
      registration.moduleId,
      snapshotRegistration(registration),
    );
  }
  async load(document: CascadeDocument): Promise<LoadedCascadeGraph> {
    if (this.disposed) misuse("runtime/disposed", "Runtime is disposed");
    this.sealed = true;
    const nodes: RuntimeNode[] = [];
    const ids = new Set<string>();
    for (const authored of document.nodes) {
      if (!authored.id || ids.has(authored.id))
        misuse(
          "runtime/invalid-node-id",
          `Invalid or duplicate node id ${authored.id}`,
        );
      ids.add(authored.id);
      const moduleId = authored.module ?? authored.type;
      if (!moduleId)
        misuse("runtime/missing-module", `Node ${authored.id} has no module`);
      const resolved =
        this.registrations.get(moduleId) ??
        (await this.host.modules.resolve(moduleId));
      if (!resolved)
        misuse(
          "runtime/module-not-found",
          `Module ${moduleId} was not registered`,
        );
      if (resolved.moduleId !== moduleId)
        misuse(
          "runtime/module-identity",
          `Resolver returned ${resolved.moduleId} for ${moduleId}`,
        );
      const snapshot = snapshotRegistration(resolved);
      if (snapshot.kind === "legacy-dynamic")
        misuse(
          "runtime/legacy-adapter-required",
          `Legacy module ${moduleId} requires the explicit legacy adapter`,
        );
      const registration = specializeCoreRegistration(
        snapshot,
        authored,
        document.nodes,
      );
      const diagnostics = validateNodeDefinition(registration.definition);
      if (diagnostics.length)
        throw new CascadeRuntimeError(
          "runtime/definition-invalid",
          diagnostics,
        );
      nodes.push(materialize(authored, registration));
    }
    const byId = new Map(nodes.map((node) => [node.id, node]));
    validateHierarchy(nodes, byId);
    const connections = (document.connections ?? []).map((connection, index) =>
      materializeConnection(connection, index, byId),
    );
    validateCardinality(byId, connections);
    validateTopology(nodes, connections);
    const graph = new Graph(
      this.host,
      nodes,
      connections,
      () => this.graphs.delete(graph),
      document.annotations,
      graphSeed(document),
      this.execution,
    );
    // The graph's own frame rate, saved with it; a run's `fps` still overrides.
    const fps = document.timeline?.fps;
    if (typeof fps === "number" && Number.isFinite(fps) && fps > 0) graph.setFps(fps);
    this.graphs.add(graph);
    return graph;
  }
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    await Promise.all([...this.graphs].map((graph) => graph.dispose()));
    await this.host.legacyShell?.dispose?.();
  }
}

class Graph implements LoadedCascadeGraph {
  private graphState: GraphState = "ready";
  private readonly byId: Map<string, RuntimeNode>;
  private readonly dataConnectionsByInput: ReadonlyMap<
    string,
    readonly RuntimeConnection[]
  >;
  private readonly dataConnectionsByNode: ReadonlyMap<
    string,
    readonly RuntimeConnection[]
  >;
  private readonly connectedInputs: ReadonlySet<string>;
  private readonly connectedOutputs: ReadonlySet<string>;
  private readonly listeners = new Set<(event: RuntimeEvent) => void>();
  private readonly diagnostics: Diagnostic[] = [];
  private active?: ActiveRun;
  private cachePlan: CachePlan = noCachePlan();
  /** The GPU runs this run fuses; empty unless the host opted in. */
  private fusion: GpuRunPlan = NO_GPU_RUNS;
  /** Writes the automatic cache entries of the run in progress, as its nodes complete. */
  private autoWriter: AutoWriter | undefined;
  private deferCacheWrites = false;
  private skipHitCones = false;
  private cacheDrains: Promise<void>[] = [];
  private activeRun?: Promise<RunResult>;
  private disposal?: Promise<void>;
  private runCounter = 0;
  private readonly authoredAnnotations: readonly Readonly<
    Record<string, unknown>
  >[];
  private readonly graphInputs: ReadonlyMap<string, RuntimeNode>;
  private readonly graphOutputs: ReadonlyMap<string, RuntimeNode>;
  /**
   * The graph's animated parameters, and the clock they resolve against.
   *
   * The clock is a value the caller sets per run (`run({ frame })`), never one
   * this graph reads: same graph plus same frame gives the same output, which
   * is the only reason a headless render can be trusted.
   */
  private readonly animator: PropAnimator<RuntimeNode>;
  private frame = MIN_FRAME;
  private fps = DEFAULT_FPS;
  /** What happens to a value a node hands over; see `RuntimeValuePolicy`. */
  private readonly values: RuntimeValuePolicy;
  constructor(
    private readonly host: RuntimeHost,
    private readonly nodes: readonly RuntimeNode[],
    private readonly connections: readonly RuntimeConnection[],
    private readonly onDispose: () => void,
    annotations: CascadeDocument["annotations"] = [],
    /** The document's seed; each node's `context.seed` derives from it. */
    private readonly seed: number = DEFAULT_GRAPH_SEED,
    /** Value policy, concurrency, node scope; see `CreateRuntimeOptions`. */
    private readonly execution: ExecutionOptions = SERIAL_EXECUTION,
  ) {
    this.values = execution.values;
    this.byId = new Map(nodes.map((node) => [node.id, node]));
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
  get state(): GraphState {
    return this.graphState;
  }
  /**
   * Everything that would stop this host running the graph, without running
   * it: a node whose environment this host is not, a bridged node that cannot
   * be bridged, a declared capability this host does not install. Empty means
   * the graph clears the same gate `run` puts it through.
   */
  preflight(): readonly Diagnostic[] {
    return this.preflightDiagnostics(this.nodes);
  }
  inspect(): GraphInspection {
    const nodes: NodeInspection[] = this.nodes.map((node) => ({
      id: node.id,
      moduleId: node.moduleId,
      runsOn: node.definition.runsOn,
      ...(node.parent ? { parent: node.parent } : {}),
      inputs: Object.fromEntries(
        Object.entries(node.definition.inputs ?? {}).map(
          ([name, definition]) => [
            name,
            {
              kind: definition.kind,
              type: definition.kind === "trigger" ? "trigger" : definition.type,
              connected: this.connectedInputs.has(`${node.id}\0${name}`),
              ...(definition.kind === "data"
                ? { value: snapshot(node.inputs[name]) }
                : {}),
            },
          ],
        ),
      ),
      outputs: Object.fromEntries(
        Object.entries(node.definition.outputs ?? {}).map(
          ([name, definition]) => [
            name,
            {
              kind: definition.kind,
              type: definition.kind === "trigger" ? "trigger" : definition.type,
              connected: this.connectedOutputs.has(`${node.id}\0${name}`),
              ...(definition.kind === "data" && node.outputs.has(name)
                ? { value: this.expose(node.outputs.get(name)) }
                : {}),
            },
          ],
        ),
      ),
      props: Object.fromEntries(
        Object.entries(node.definition.props ?? {}).map(
          ([name, definition]) => [
            name,
            { type: definition.type, value: snapshot(node.props[name]) },
          ],
        ),
      ),
    }));
    return Object.freeze({
      state: this.graphState,
      interface: Object.freeze({
        inputs: boundaryInspection(this.graphInputs, "output"),
        outputs: boundaryInspection(this.graphOutputs, "output"),
      }),
      nodes: Object.freeze(nodes),
      connections: Object.freeze(
        this.connections.map((connection) =>
          Object.freeze({
            source: Object.freeze({ ...connection.source }),
            target: Object.freeze({ ...connection.target }),
          }),
        ),
      ),
      diagnostics: Object.freeze([...this.diagnostics]),
    });
  }
  async setInput(
    nodeId: string,
    inputName: string,
    value: unknown,
  ): Promise<void> {
    this.requireReady();
    const node = this.requireNode(nodeId);
    const definition = node.definition.inputs?.[inputName];
    if (!definition || definition.kind !== "data")
      misuse(
        "runtime/invalid-input",
        `${nodeId}.${inputName} is not a data input`,
      );
    node.inputs[inputName] = runtimeValue(
      value,
      definition.type,
      !("default" in definition),
      `${nodeId}.${inputName}`,
    );
  }
  setGraphInput(name: string, value: unknown): Promise<void> {
    const node = this.graphInputs.get(name);
    if (!node)
      return Promise.reject(runtimeError("runtime/graph-input-not-found", `Unknown graph input ${name}`));
    return this.setInput(node.id, "value", value);
  }
  async setProp(
    nodeId: string,
    propName: string,
    value: unknown,
  ): Promise<void> {
    this.requireReady();
    const node = this.requireNode(nodeId);
    if (isStructuralProp(node, propName))
      misuse(
        "runtime/structural-prop",
        `${nodeId}.${propName} is structural and requires a graph reload`,
      );
    if (!node.definition.props?.[propName])
      misuse("runtime/invalid-prop", `${nodeId}.${propName} is not a prop`);
    const resolved = runtimeValue(
      value,
      node.definition.props[propName].type,
      false,
      `${nodeId}.${propName}`,
    );
    node.props[propName] = resolved;
    this.rebind(node, propName, resolved);
  }
  /**
   * Keep a bound prop's STORED value in step with a direct write.
   *
   * A channel or an expression still wins on the next resolve — setting a
   * keyed parameter's value does not delete its keys, in Studio or here — but
   * the value written is the one the parameter falls back to, so dropping it
   * would make a later `clearChannel` reinstate a number nobody chose.
   */
  private rebind(node: RuntimeNode, propName: string, value: unknown): void {
    const binding = node.bindings[propName];
    if (binding) node.bindings[propName] = { ...binding, value };
  }
  private reportDiagnostic(diagnostic: Diagnostic): void {
    this.diagnostics.push(diagnostic);
    this.emit({ type: "diagnostic", diagnostic });
  }
  async applyPreset(preset: CascadePreset): Promise<void> {
    this.requireReady();
    if (preset.version !== 1)
      misuse("runtime/invalid-preset", "Preset version must be 1");
    const inputDrafts: Array<readonly [RuntimeNode, string, unknown]> = [];
    const propDrafts: Array<readonly [RuntimeNode, string, unknown]> = [];
    for (const [nodeId, values] of Object.entries(preset.nodes)) {
      const node = this.requireNode(nodeId);
      for (const [name, value] of Object.entries(values.inputs ?? {})) {
        const definition = node.definition.inputs?.[name];
        if (!definition || definition.kind !== "data")
          misuse(
            "runtime/invalid-input",
            `${nodeId}.${name} is not a data input`,
          );
        inputDrafts.push([
          node,
          name,
          runtimeValue(
            value,
            definition.type,
            !("default" in definition),
            `${nodeId}.${name}`,
          ),
        ]);
      }
      for (const [name, value] of Object.entries(values.props ?? {})) {
        const definition = node.definition.props?.[name];
        if (!definition)
          misuse("runtime/invalid-prop", `${nodeId}.${name} is not a prop`);
        if (isStructuralProp(node, name))
          misuse(
            "runtime/structural-prop",
            `${nodeId}.${name} is structural and cannot be changed by a preset`,
          );
        propDrafts.push([
          node,
          name,
          runtimeValue(value, definition.type, false, `${nodeId}.${name}`),
        ]);
      }
    }
    for (const [node, name, value] of inputDrafts) node.inputs[name] = value;
    for (const [node, name, value] of propDrafts) {
      node.props[name] = value;
      this.rebind(node, name, value);
    }
  }
  /**
   * The frame this graph is cooking at, and the rate frames are counted in.
   *
   * Separate from `run` so a caller can scrub without cooking — and so that
   * `setFrame` then `inspect()` reports a keyed parameter at that frame, which
   * is what a panel needs and what `run` alone cannot give it.
   */
  setFrame(frame: number): void {
    if (!Number.isFinite(frame)) return;
    this.frame = Math.max(MIN_FRAME, frame);
    this.animator.setFrame(this.frame);
    this.animator.resolveAll();
  }
  setFps(fps: number): void {
    if (!Number.isFinite(fps)) return;
    this.fps = Math.max(1, fps);
    this.animator.setFps(this.fps);
    this.animator.resolveAll();
  }
  getFrame(): number {
    return this.frame;
  }
  getFps(): number {
    return this.fps;
  }
  async settleCacheWrites(): Promise<void> {
    const drains = this.cacheDrains.splice(0);
    await Promise.all(drains);
  }
  run(options: RunOptions = {}): Promise<RunResult> {
    // The frame belongs to the run, not to the graph's history: a render loop
    // states which frame it wants and gets exactly that, with no dependence on
    // what the previous run left behind.
    this.deferCacheWrites = options.deferCacheWrites === true;
    this.skipHitCones = options.skipHitCones === true;
    if (options.fps !== undefined) this.setFps(options.fps);
    if (options.frame !== undefined) this.setFrame(options.frame);
    // Every bound parameter, resolved before any node executes — so a node
    // still receives a plain number and never reads a clock.
    else this.animator.resolveAll();
    return this.trackRun(
      options.target ?? { kind: "all" },
      options.signal,
      options.runId,
      undefined,
      options.reuse === true || options.reuse === "strict" ? options.reuse : false,
    );
  }
  trigger(
    nodeId: string,
    inputName: string,
    payload?: JsonValue,
    options: Readonly<{ signal?: CascadeAbortSignal; runId?: string }> = {},
  ): Promise<RunResult> {
    const node = this.requireNode(nodeId);
    if (node.definition.inputs?.[inputName]?.kind !== "trigger")
      return Promise.reject(
        runtimeError(
          "runtime/invalid-trigger",
          `${nodeId}.${inputName} is not a trigger input`,
        ),
      );
    return this.trackRun(
      { kind: "node", nodeId },
      options.signal,
      options.runId,
      { nodeId, inputName, payload },
    );
  }
  cancel(reason = "Cancelled"): void {
    if (!this.active || this.active.signal.aborted) return;
    this.graphState = "cancelling";
    this.active.reason = reason;
    this.active.signal.abort(reason);
    this.emit({ type: "run:cancel", runId: this.active.runId, reason });
  }
  subscribe(listener: (event: RuntimeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  getOutput(nodeId: string, outputName: string): unknown {
    return this.expose(this.requireNode(nodeId).outputs.get(outputName));
  }
  /**
   * An output value as callers see it. Under `"freeze"` every output was
   * deep-frozen when it was set, so this is the value itself (the snapshot is
   * a lookup); under `"trust"` it is handed out as the producer made it.
   */
  private expose(value: unknown): unknown {
    return this.values === "trust" ? value : snapshot(value);
  }
  getGraphOutput(name: string): unknown {
    const node = this.graphOutputs.get(name);
    if (!node)
      misuse("runtime/graph-output-not-found", `Unknown graph output ${name}`);
    return this.getOutput(node.id, "output");
  }
  getOutputs(nodeId: string): ReadonlyMap<string, unknown> {
    return immutableMap(
      [...this.requireNode(nodeId).outputs].map(([name, value]) => [
        name,
        this.expose(value),
      ]),
    );
  }
  dispose(): Promise<void> {
    this.disposal ??= this.performDispose();
    return this.disposal;
  }

  private trackRun(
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

  private async performDispose(): Promise<void> {
    if (this.graphState === "disposed") return;
    this.cancel("Graph disposed");
    try {
      await this.activeRun;
    } catch {
      // API/preflight failures are already exposed to the run caller.
    }
    this.graphState = "disposed";
    this.listeners.clear();
    this.onDispose();
  }

  private async executeRun(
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
      const insideFeedback = this.feedbackDescendants();
      const ordered = topological(this.nodes, this.connections).filter(
        (node) => initial.includes(node) && !insideFeedback.has(node.id),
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
            this.emit({ type: "node:start", runId, nodeId: node.id });
            this.emit({ type: "node:complete", runId, nodeId: node.id });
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
          if (!signal.aborted && !fused(node)) node.lastCook = this.cookKey(node);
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
  private async cookConcurrently(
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
          this.emit({ type: "node:start", runId, nodeId: node.id });
          this.emit({ type: "node:complete", runId, nodeId: node.id });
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
            if (!signal.aborted && !this.fusion.tails.has(node.id)) node.lastCook = this.cookKey(node);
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
  /** Chains of fusable image nodes for this run, or none when fusion is off or the run is a reuse or trigger run. */
  private planFusion(ordered: readonly RuntimeNode[], off: boolean): GpuRunPlan {
    const gpuRuns = this.execution.gpuRuns;
    if (!gpuRuns || off) return NO_GPU_RUNS;
    const plan = this.cachePlan;
    return planGpuRuns({
      ordered,
      connections: this.connections.filter((connection) => connection.kind === "data"),
      gpuRuns,
      blocked: new Set([...plan.cut, ...plan.hits.keys(), ...plan.auto.hits.keys()]),
      readsBundle: (node) => readsBundleFields(node as RuntimeNode),
    });
  }
  /** What the unfused cook of `node` would see on input `name`. */
  private inputValue(node: RuntimeNode, name: string): unknown {
    const connection = (this.dataConnectionsByInput.get(`${node.id}\0${name}`) ?? [])[0];
    return connection ? this.requireNode(connection.source.nodeId).outputs.get(connection.source.outputName) : node.inputs[name];
  }
  /** Counted against the I/O lanes: `ioBound`, I/O lanes configured, and not a node that cooks alone. */
  private isIoLane(node: RuntimeNode): boolean {
    return (this.execution.ioLanes ?? 0) > 0 && node.definition.ioBound === true && !cooksAlone(node);
  }
  private async executeNode(
    node: RuntimeNode,
    runId: string,
    signal: MutableAbortSignal,
    triggers: Record<string, TriggerEvent>,
    enqueue: (
      nodeId: string,
      inputName: string,
      payload: JsonValue | undefined,
      source: TriggerEvent["source"],
    ) => void,
  ): Promise<void> {
    const scope = this.execution.nodeScope;
    const began = this.host.now();
    try {
      if (!scope) return await this.cookNode(node, runId, signal, triggers, enqueue);
      return await scope(node.id, () => this.cookNode(node, runId, signal, triggers, enqueue));
    } finally {
      this.cachePlan.cookMs.set(node.id, this.host.now() - began);
    }
  }
  /**
   * Keys every `cascade.core.Cache` in the run, probes the host's store, and
   * decides which upstream nodes a hit makes unnecessary. Runs before anything
   * cooks, so a read-only miss fails the run before any work is spent.
   */
  private async planCaches(ordered: readonly RuntimeNode[]): Promise<CachePlan> {
    const plan = noCachePlan();
    const caches = ordered.filter((node) => node.moduleId === CACHE_MODULE);
    const automatic = !!this.host.autoCache && !!this.host.cache;
    if (!caches.length && !automatic) return plan;
    const store = this.host.cache;
    if (!store) {
      for (const cache of caches) plan.off.set(cache.id, "this host has no cache store");
      return plan;
    }
    // Cheap decisions first, no hashing: which nodes could ever be stored (module capability, per module).
    const codeOf = new Map<string, { source: string; stage: boolean }>();
    const candidates = automatic
      ? ordered.map((node) => {
          // The executor's text and its runStage scan are per module, not per node.
          let code = codeOf.get(node.moduleId);
          if (!code && node.execute) {
            code = { source: node.execute.toString(), stage: callsStage(node.execute) };
            codeOf.set(node.moduleId, code);
          }
          const pure = !!code && !this.isRemote(node) && pureCapabilities(node.definition.capabilities) && !readsBundleFields(node) && !code.stage;
          const outputs = Object.values(node.definition.outputs ?? {});
          return {
            id: node.id,
            moduleId: node.moduleId,
            pure,
            stores: pure && node.moduleId !== CACHE_MODULE && !isBoundaryModule(node.moduleId) && outputs.some((port) => port.kind === "data"),
            source: code?.source ?? "",
          };
        })
      : [];
    // A graph where nothing can be stored and no Cache node exists plans nothing.
    if (!caches.length && !candidates.some((candidate) => candidate.stores)) return plan;
    const triggerPort = (node: RuntimeNode) =>
      [...Object.values(node.definition.inputs ?? {}), ...Object.values(node.definition.outputs ?? {})].some((port) => port.kind === "trigger");
    const insideFeedback = this.feedbackDescendants();
    const views = new Map<string, CacheNodeView>();
    const wires = (id: string, name: string, as: string) =>
      (this.dataConnectionsByInput.get(`${id}\0${name}`) ?? []).map((connection) => ({
        input: as,
        nodeId: connection.source.nodeId,
        output: connection.source.outputName,
      }));
    for (const node of this.nodes) {
      let sources = Object.keys(node.definition.inputs ?? {}).flatMap((name) => wires(node.id, name, name));
      let inputs = node.inputs;
      if (node.moduleId === "cascade.core.Input" && node.parent) {
        // A subnet's Input is its parent's wired input: keyed by the outer wire (or the typed value there).
        const name = `input_${integerProp(node.props.inputIndex)}`;
        sources = wires(node.parent, name, "value");
        inputs = { value: this.byId.get(node.parent)?.inputs[name] ?? null };
      } else if (node.moduleId === "cascade.core.Subnet")
        // A subnet's value is what its inner Outputs hold.
        for (const child of this.nodes)
          if (child.parent === node.id && child.moduleId === "cascade.core.Output")
            sources.push({ input: `inner:${child.id}`, nodeId: child.id, output: "output" });
      views.set(node.id, {
        id: node.id,
        moduleId: node.moduleId,
        props: node.props,
        inputs,
        seed: nodeSeed(this.seed, node.id),
        sources,
        stateful: node.definition.container === "feedback" || insideFeedback.has(node.id) || triggerPort(node),
      });
    }
    const keys = caches.length ? await keyCaches(views, caches.map((node) => node.id), store) : new Map<string, CacheKeyInfo>();
    const hitInfo = new Map<string, CacheKeyInfo>();
    for (const cache of caches) {
      const info = keys.get(cache.id)!;
      if (info.unsupported) {
        plan.off.set(cache.id, `cannot key the upstream graph: ${info.unsupported}`);
        continue;
      }
      plan.info.set(cache.id, info);
      const mode = String(cache.props.mode ?? "auto");
      if (mode === "rebuild") continue;
      const hit = await store.read(cache.id, info.key);
      if (hit) {
        plan.hits.set(cache.id, hit);
        hitInfo.set(cache.id, info);
      } else if (mode === "read-only")
        misuse("runtime/cache-miss", `${cache.id} is read-only and nothing is stored for key ${info.key}`);
    }
    const consumers = new Map<string, string[]>();
    for (const connection of this.connections) {
      const list = consumers.get(connection.source.nodeId) ?? [];
      list.push(connection.target.nodeId);
      consumers.set(connection.source.nodeId, list);
    }
    // Boundary reads have no connection: an Output is read by its Subnet, a subnet's
    // Input reads the outer wire. They are readers all the same.
    for (const view of views.values())
      if (view.moduleId === "cascade.core.Input" || view.moduleId === "cascade.core.Subnet")
        for (const source of view.sources) {
          const list = consumers.get(source.nodeId) ?? [];
          list.push(view.id);
          consumers.set(source.nodeId, list);
        }
    const inRun = new Set(ordered.map((node) => node.id));
    for (const id of exclusiveCone(hitInfo, consumers, inRun)) plan.cut.add(id);
    if (automatic) {
      const auto = await planAutoCache(candidates, views, plan.cut, store);
      plan.auto.keys = auto.keys;
      plan.auto.hits = auto.hits;
      if (this.skipHitCones && auto.hits.size)
        for (const id of exclusiveCone(new Map([...auto.hits.keys()].map((id) => [id, auto.keys.get(id)!])), consumers, inRun)) plan.cut.add(id);
    }
    return plan;
  }
  /** Sets a Cache node's outputs and tells listeners, for a hit or for the status after a miss. */
  private async finishCache(node: RuntimeNode, pending: Map<string, unknown>): Promise<void> {
    const plan = this.cachePlan;
    const mode = String(node.props.mode ?? "auto");
    const status = (value: Record<string, unknown>) =>
      outputValue(value, { type: "any" }, `${node.id}.cache`, this.values);
    const off = plan.off.get(node.id);
    if (off !== undefined) {
      pending.set("cache", status({ state: "off", cached: false, mode, reason: off }));
      return;
    }
    const info = plan.info.get(node.id)!;
    const seconds = Math.round(([...info.cone].reduce((total, id) => total + (plan.cookMs.get(id) ?? 0), 0) + (plan.cookMs.get(node.id) ?? 0))) / 1000;
    const protect = node.props.protect === true;
    try {
      const written = await this.host.cache!.write(node.id, info.key, {
        value: pending.get("value"),
        protect,
        manifest: {
          format: "cascade.cache",
          version: 1,
          node: node.id,
          key: info.key,
          kind: "value",
          input: { files: info.files },
          engine: "cascade.core.Cache",
          modules: info.modules,
          settings: { mode, protect },
          cost: { paid: false, seconds },
          parents: info.parents,
        },
      });
      if (written.value !== undefined) pending.set("value", outputValue(written.value, { type: "any" }, `${node.id}.value`, this.values));
      pending.set("cache", status({ state: mode === "rebuild" ? "rebuilt" : "computed", cached: true, mode, key: info.key, path: written.path, bytes: written.bytes, created: written.created, seconds }));
    } catch (error) {
      if ((error as { code?: string }).code !== "cache/unstorable") throw error;
      pending.set("cache", status({ state: "uncacheable", cached: false, mode, key: info.key, reason: (error as Error).message }));
    }
  }
  private async cookNode(
    node: RuntimeNode,
    runId: string,
    signal: MutableAbortSignal,
    triggers: Record<string, TriggerEvent>,
    enqueue: (
      nodeId: string,
      inputName: string,
      payload: JsonValue | undefined,
      source: TriggerEvent["source"],
    ) => void,
  ): Promise<void> {
    this.emit({ type: "node:start", runId, nodeId: node.id });
    const autoHit = this.cachePlan.auto.hits.get(node.id);
    if (autoHit) {
      // Every output this node set last time comes off disk; the node does not cook.
      const stored = (autoHit.value as { outputs: Record<string, unknown> }).outputs;
      for (const [name, value] of Object.entries(stored)) {
        const definition = node.definition.outputs?.[name];
        if (!definition || definition.kind !== "data") continue;
        const output = outputValue(value, definition, `${node.id}.${name}`, this.values);
        node.outputs.set(name, output);
        this.emit({ type: "node:output", runId, nodeId: node.id, outputName: name, value: this.expose(output) });
      }
      this.emit({ type: "node:complete", runId, nodeId: node.id, cached: true });
      return;
    }
    const hit = this.cachePlan.hits.get(node.id);
    if (hit) {
      // A Cache hit: the value comes off disk and nothing upstream was cooked for it.
      const info = this.cachePlan.info.get(node.id)!;
      const cost = (hit.manifest.cost ?? {}) as { seconds?: number };
      const values: Record<string, unknown> = {
        value: hit.value,
        cache: {
          state: "hit",
          cached: true,
          mode: String(node.props.mode ?? "auto"),
          key: info.key,
          path: hit.path,
          bytes: hit.bytes,
          created: hit.manifest.created ?? null,
          seconds: cost.seconds ?? null,
        },
      };
      for (const [name, value] of Object.entries(values)) {
        const stored = outputValue(value, { type: "any" }, `${node.id}.${name}`, this.values);
        node.outputs.set(name, stored);
        this.emit({ type: "node:output", runId, nodeId: node.id, outputName: name, value: this.expose(stored) });
      }
      this.emit({ type: "node:complete", runId, nodeId: node.id });
      return;
    }
    /**
     * `cascade.core.Previous` reads the carried state off its container, the
     * same way `cascade.core.Input` reads the parent's wired input: a boundary's
     * value comes from the parent's evaluation, not from a wire of its own.
     *
     * Outside a container it falls through to its own `initial`, which is what
     * makes a node dragged out of a loop explicable rather than an error.
     */
    if (node.moduleId === "cascade.core.Previous") {
      const container = this.enclosingFeedback(node);
      const state = container ? this.feedbackState.get(container) : undefined;
      if (state) {
        node.outputs.set("value", state.value);
        node.outputs.set("step", state.step);
        this.emit({ type: "node:complete", runId, nodeId: node.id });
        return;
      }
    }
    const inputs = Object.fromEntries(
      Object.entries(node.definition.inputs ?? {}).map(([name, definition]) => {
        if (definition.kind === "trigger") return [name, triggers[name]];
        if (
          node.moduleId === "cascade.core.Input" &&
          name === "value" &&
          node.parent
        ) {
          const parent = this.requireNode(node.parent);
          const index = integerProp(node.props.inputIndex);
          return [name, this.dataInputValue(parent, `input_${index}`)];
        }
        const connections =
          this.dataConnectionsByInput.get(`${node.id}\0${name}`) ?? [];
        if (definition.variadic) {
          const values = connections.map((connection) =>
            this.requireNode(connection.source.nodeId).outputs.get(
              connection.source.outputName,
            ),
          );
          if (!values.length && node.inputs[name] !== undefined)
            values.push(node.inputs[name]);
          return [name, Object.freeze(values)];
        }
        const connection = connections[0];
        const value = connection
          ? this.requireNode(connection.source.nodeId).outputs.get(
              connection.source.outputName,
            )
          : node.inputs[name];
        // A consumer that declares the fields it reads sees only those, so
        // the declaration is the dependency rather than a comment about it.
        return [
          name,
          definition.type === "bundle" && definition.fields
            ? selectBundleFields(value, definition.fields)
            : value,
        ];
      }),
    );
    Object.freeze(inputs);
    // A parameter whose expression reads a wired bundle field resolves now,
    // when the bundle has been cooked, not at the start of the run.
    if (readsBundleFields(node)) this.animator.resolveNode(node);
    if (this.isRemote(node)) {
      const bridge = this.host.capabilities.serverBridge;
      if (!bridge)
        throw runtimeError(
          "runtime/bridge-missing",
          `No server bridge for ${node.moduleId}`,
        );
      const progress = {
        report: (event: {
          progress?: number;
          message?: string;
          detail?: JsonValue;
        }) =>
          this.emit({
            type: "node:progress",
            runId,
            nodeId: node.id,
            ...event,
          }),
      };
      const response = await bridge.execute(
        {
          moduleId: node.moduleId,
          nodeId: node.id,
          inputs: inputs as never,
          props: Object.freeze({ ...node.props }) as never,
        },
        { signal, progress },
      );
      for (const diagnostic of response.diagnostics) {
        this.diagnostics.push(diagnostic);
        this.emit({ type: "diagnostic", runId, diagnostic });
      }
      for (const name of Object.keys(node.definition.outputs ?? {}))
        if (name in response.outputs) {
          const definition = node.definition.outputs?.[name];
          if (!definition || definition.kind !== "data") continue;
          const value = outputValue(
            response.outputs[name],
            definition,
            `${node.id}.${name}`,
            this.values,
          );
          node.outputs.set(name, value);
          this.emit({
            type: "node:output",
            runId,
            nodeId: node.id,
            outputName: name,
            value,
          });
        }
      this.emit({ type: "node:complete", runId, nodeId: node.id });
      return;
    }
    if (!node.execute)
      throw runtimeError(
        "runtime/executor-missing",
        `Executor ${node.moduleId} was not loaded`,
      );
    const pendingData = new Map<string, unknown>();
    const pendingTriggers: { name: string; payload?: JsonValue }[] = [];
    const outputs = Object.fromEntries(
      Object.entries(node.definition.outputs ?? {}).map(
        ([name, definition]) => [
          name,
          definition.kind === "trigger"
            ? {
                trigger: (payload?: JsonValue) =>
                  pendingTriggers.push({
                    name,
                    ...(payload === undefined
                      ? {}
                      : { payload: snapshot(payload) as JsonValue }),
                  }),
              }
            : {
                set: (value: unknown) =>
                  pendingData.set(
                    name,
                    outputValue(value, definition, `${node.id}.${name}`, this.values),
                  ),
              },
        ],
      ),
    );
    const capabilityEntries: [NodeCapabilityName, unknown][] = [];
    for (const name of node.definition.capabilities ?? []) {
      const installed = this.host.capabilities[name];
      if (name === "gpu" && isGpuHost(installed)) {
        await installed.ensure();
        const gpu = installed.forNode(node.id);
        const shortfall = gpuLimitShortfall(node.id, node.definition.gpuLimits, gpu);
        if (shortfall) throw new Error(shortfall);
        capabilityEntries.push([name, gpu]);
      } else {
        capabilityEntries.push([
          name,
          name === "shell"
            ? bindShellToRun(this.host.capabilities.shell, signal)
            : installed,
        ]);
      }
    }
    const capabilities = Object.freeze(Object.fromEntries(capabilityEntries));
    const props = Object.freeze({ ...node.props });
    const progress = {
      report: (event: {
        progress?: number;
        message?: string;
        detail?: JsonValue;
      }) =>
        this.emit({ type: "node:progress", runId, nodeId: node.id, ...event }),
    };
    const seed = nodeSeed(this.seed, node.id);
    const cookStart = this.host.now();
    const fusedRun = this.fusion.tails.get(node.id);
    const gpuRuns = this.execution.gpuRuns;
    if (fusedRun && gpuRuns) {
      // The whole chain cooks here, on the tail: its own inputs are not read, the head's and every layer's are.
      const image = (outputs as unknown as { image: { set(value: unknown): void } }).image;
      await gpuRuns.cook({
        members: fusedRun,
        input: (nodeId, name) => this.inputValue(this.requireNode(nodeId), name),
        context: { nodeId: node.id, capabilities, signal },
        set: (value) => image.set(value),
      });
    } else
    await node.execute({
      nodeId: node.id,
      ...(this.host.graphFile ? { graphFile: this.host.graphFile } : {}),
      inputs,
      outputs,
      props,
      capabilities,
      signal,
      progress,
      seed,
      // Fresh per cook: a node that draws N numbers draws the same N each time.
      random: seededRandom(seed),
    } as never);
    if (signal.aborted) return;
    if (node.definition.container === "feedback") {
      // Resolved here rather than in the node's own execute, because the loop
      // needs the graph and a definition-v1 node is given only its own id.
      const feedback = await this.runFeedback(node, runId, signal, enqueue);
      if (signal.aborted) return;
      pendingData.set("result", feedback.result);
      pendingData.set("history", feedback.history);
    }
    if (node.moduleId === "cascade.core.Subnet") {
      for (const child of this.nodes) {
        if (
          child.parent !== node.id ||
          child.moduleId !== "cascade.core.Output"
        ) continue;
        const name = `output_${integerProp(child.props.outputIndex)}`;
        if (node.definition.outputs?.[name]?.kind === "data")
          pendingData.set(name, child.outputs.get("output"));
      }
    }
    if (node.moduleId === CACHE_MODULE) await this.finishCache(node, pendingData);
    const autoKey = this.cachePlan.auto.keys.get(node.id);
    const autoCook = this.host.now() - cookStart;
    // A fused tail never enters the cache: GPU pixels are not the libvips reference.
    if (!fusedRun && autoKey && this.host.autoCache && autoCook >= this.host.autoCache.minMs) {
      const write = { id: node.id, info: autoKey, outputs: Object.fromEntries(pendingData), seconds: Math.round(autoCook) / 1000 };
      this.cachePlan.auto.writes.push(write);
      if (!signal.aborted) this.autoWriter?.add(write);
    }
    for (const name of Object.keys(node.definition.outputs ?? {}))
      if (pendingData.has(name)) {
        const value = pendingData.get(name);
        node.outputs.set(name, value);
        // The stored value is already frozen (or trusted), so the event
        // carries it as is rather than a fresh copy nobody may read.
        this.emit({
          type: "node:output",
          runId,
          nodeId: node.id,
          outputName: name,
          value: this.expose(value),
        });
      }
    for (const emitted of pendingTriggers)
      for (const connection of this.connections) {
        if (
          connection.kind === "trigger" &&
          connection.source.nodeId === node.id &&
          connection.source.outputName === emitted.name
        )
          enqueue(
            connection.target.nodeId,
            connection.target.inputName,
            emitted.payload,
            { nodeId: node.id, outputName: emitted.name },
          );
      }
    this.emit({ type: "node:complete", runId, nodeId: node.id });
  }
  private preflightDiagnostics(nodes: readonly RuntimeNode[]): readonly Diagnostic[] {
    return preflightDiagnostics({ host: this.host, byId: this.byId, dataConnectionsByInput: this.dataConnectionsByInput }, nodes);
  }
  private assertPreflight(nodes: readonly RuntimeNode[]): void {
    const [first] = this.preflightDiagnostics(nodes).filter(
      (diagnostic) => !RUN_TOLERATED_CODES.has(diagnostic.code),
    );
    if (first) throw new CascadeRuntimeError(first.code, [first]);
  }
  private isRemote(node: RuntimeNode): boolean {
    return isRemote(this.host, node);
  }
  private async loadExecute(node: RuntimeNode): Promise<void> {
    node.execute ??= (await node.registration.loadExecute(
      this.host.environment,
    )) as NodeExecute;
  }
  private runSelection(target: RunTarget): {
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
    const reachable = this.dataClosure(root.id);
    if (reachable.some(isGated))
      misuse(
        "runtime/invalid-target",
        `Target ${root.id} depends on a trigger event`,
      );
    return { reachable, initial: reachable };
  }
  private dataClosure(nodeId: string): RuntimeNode[] {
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
  private gatedDataDescendants(): ReadonlySet<string> {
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
  private triggerDataAncestors(nodeId: string): RuntimeNode[] {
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
  private triggerReachable(nodeId: string): RuntimeNode[] {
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
  private finish(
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
  private emit(event: RuntimeEvent): void {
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
  private requireReady(): void {
    if (this.graphState !== "ready")
      misuse("runtime/invalid-state", `Graph is ${this.graphState}`);
  }
  private isDisposed(): boolean {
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
  private readonly feedbackState = new Map<
    string,
    { readonly value: unknown; readonly step: number }
  >();

  /**
   * Every node under a feedback container, transitively.
   *
   * These are excluded from the main cook order — the container runs them, once
   * per step. Computed once per run rather than per step: the hierarchy cannot
   * change mid-run, and this is walked for every node in the order.
   */
  /**
   * Early cutoff for `run({ reuse: true })`: a node whose wired inputs are the
   * very same values and whose resolved props are equal keeps its outputs.
   *
   * Sound because a definition-v1 node may observe only its inputs, its props
   * and declared capabilities, and time reaches it through props. Upstream
   * reuse keeps output identity, so one unchanged stage skips everything below
   * it that is unchanged too. Trigger-driven, feedback and remote nodes always
   * cook. Off by default: a host opts in when it re-runs a graph on every edit.
   */
  /** Whether any data input of `node` (or, for a subnet, any inner output)
   *  comes from a node in `cooked`. */
  private feedsFrom(node: RuntimeNode, cooked: ReadonlySet<string>): boolean {
    for (const name of Object.keys(node.definition.inputs ?? {})) {
      for (const connection of this.dataConnectionsByInput.get(`${node.id}\0${name}`) ?? [])
        if (cooked.has(connection.source.nodeId)) return true;
    }
    if (node.moduleId === "cascade.core.Input" && node.parent && cooked.size) return true;
    if (node.moduleId === "cascade.core.Subnet")
      for (const child of this.nodes) if (child.parent === node.id && cooked.has(child.id)) return true;
    return false;
  }
  private reusable(node: RuntimeNode): boolean {
    const last = node.lastCook;
    if (!last || this.isRemote(node) || node.definition.container === "feedback") return false;
    if (Object.values(node.definition.inputs ?? {}).some((input) => input.kind === "trigger")) return false;
    if (Object.values(node.definition.outputs ?? {}).some((output) => output.kind === "trigger")) return false;
    const next = this.cookKey(node);
    return sameValues(last.inputs, next.inputs, Object.is) && sameValues(last.props, next.props, sameJson);
  }
  private cookKey(node: RuntimeNode): { inputs: unknown[]; props: unknown[] } {
    const inputs: unknown[] = [];
    for (const [name, definition] of Object.entries(node.definition.inputs ?? {})) {
      if (definition.kind !== "data") continue;
      if (node.moduleId === "cascade.core.Input" && name === "value" && node.parent) {
        const parent = this.requireNode(node.parent);
        inputs.push(this.dataInputValue(parent, `input_${integerProp(node.props.inputIndex)}`));
        continue;
      }
      const connections = this.dataConnectionsByInput.get(`${node.id}\0${name}`) ?? [];
      if (!connections.length) inputs.push(node.inputs[name]);
      for (const connection of connections)
        inputs.push(this.requireNode(connection.source.nodeId).outputs.get(connection.source.outputName));
    }
    // A subnet's outputs are its inner Output nodes' values, which are inputs in all but name.
    if (node.moduleId === "cascade.core.Subnet")
      for (const child of this.nodes)
        if (child.parent === node.id && child.moduleId === "cascade.core.Output") inputs.push(child.outputs.get("output"));
    return { inputs, props: Object.keys(node.definition.props ?? {}).map((name) => node.props[name]) };
  }
  private feedbackDescendants(): Set<string> {
    const containers = new Set(
      this.nodes
        .filter((node) => node.definition.container === "feedback")
        .map((node) => node.id),
    );
    if (!containers.size) return new Set();
    const inside = new Set<string>();
    for (const node of this.nodes) {
      let parent = node.parent;
      const seen = new Set<string>();
      while (parent && !seen.has(parent)) {
        seen.add(parent);
        if (containers.has(parent)) {
          inside.add(node.id);
          break;
        }
        parent = this.byId.get(parent)?.parent;
      }
    }
    return inside;
  }

  /**
   * Run a feedback container's contents `steps` times and return the last
   * result.
   *
   * The order the children run in is the graph's own topological order
   * restricted to this container's descendants, which is what makes the forces
   * inside behave like nodes rather than like a list: wiring one into another
   * changes the order they apply in.
   */
  private async runFeedback(
    node: RuntimeNode,
    runId: string,
    signal: MutableAbortSignal,
    enqueue: (
      nodeId: string,
      inputName: string,
      payload: JsonValue | undefined,
      source: TriggerEvent["source"],
    ) => void,
  ): Promise<Readonly<{ result: unknown; history: readonly unknown[] }>> {
    const initial = this.dataInputValue(node, "initial");
    const requested = this.dataInputValue(node, "steps");
    const steps = Math.max(0, Math.trunc(Number(requested ?? 0)));
    if (!Number.isFinite(steps))
      throw runtimeError(
        "runtime/feedback-steps",
        `${node.id}.steps is not a finite number`,
      );

    const children = topological(this.nodes, this.connections).filter(
      (child) => this.enclosingFeedback(child) === node.id,
    );

    // The step's result comes from the Output boundary at index 0, the same
    // convention a subnet uses. Resolved before the loop so that a container
    // with no Output fails immediately rather than after simulating everything
    // and finding nothing to return.
    const sink = children.find(
      (child) =>
        child.parent === node.id &&
        child.moduleId === "cascade.core.Output" &&
        integerProp(child.props.outputIndex) === 0,
    );
    if (steps > 0 && !sink)
      throw runtimeError(
        "runtime/feedback-no-output",
        `${node.id} has no cascade.core.Output inside it, so a step has no result to carry. Add one and wire the step's result into it.`,
      );

    /**
     * How many step results to keep for the `history` output.
     *
     * Zero by default and read once, before the loop: a simulation that
     * quietly held every frame of its own geometry would be the difference
     * between a preview and a tab that runs out of memory, so keeping history
     * is something a graph asks for and bounds.
     */
    const keep = Math.max(0, integerProp(node.props.history));
    const history: unknown[] = [];

    // Zero steps is the initial state, not a failure: frame zero of a
    // simulation is where it starts, and a graph that throws at the beginning
    // of the timeline is unusable.
    let carried = initial;
    try {
      for (let step = 0; step < steps; step += 1) {
        if (signal.aborted) break;
        this.feedbackState.set(node.id, { value: carried, step });
        for (const child of children) {
          if (signal.aborted) break;
          await this.executeNode(child, runId, signal, {}, enqueue);
        }
        if (signal.aborted) break;
        carried = sink!.outputs.get("output");
        if (keep > 0) {
          history.push(carried);
          // Trimmed inside the loop rather than after it, so the peak memory is
          // the cap and not the step count.
          if (history.length > keep) history.shift();
        }
      }
      return Object.freeze({
        result: carried,
        // Recorded as settled, so reading `history` back is not a copy.
        history: settle(history),
      });
    } finally {
      this.feedbackState.delete(node.id);
    }
  }

  /** The nearest ancestor that is a feedback container, or undefined. */
  private enclosingFeedback(node: RuntimeNode): string | undefined {
    let parent = node.parent;
    const seen = new Set<string>();
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      const candidate = this.byId.get(parent);
      if (candidate?.definition.container === "feedback") return candidate.id;
      parent = candidate?.parent;
    }
    return undefined;
  }

  private requireNode(id: string): RuntimeNode {
    const node = this.byId.get(id);
    if (!node) misuse("runtime/node-not-found", `Unknown node ${id}`);
    return node;
  }
  private dataInputValue(node: RuntimeNode, inputName: string): unknown {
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

