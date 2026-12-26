import { validateNodeDefinition, type CascadeAbortSignal, type Diagnostic, type JsonValue } from "@cascade/contracts";
import { CascadeRuntimeError } from "./error.js";
import { inputValue, misuse, runtimeError, runtimeValue, snapshot } from "./runtimeValues.js";
import { builtinNodeRegistrations } from "./builtins/index.js";
import { MIN_FRAME } from "./expressions/time.js";
import { graphSeed } from "./seed.js";
import { PieceMemory } from "./pieceMemory.js";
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
  RuntimeEvent,
  RuntimeHost,
} from "./types.js";
import { preflightDiagnostics } from "./runtimePreflight.js";
import { SERIAL_EXECUTION } from "./runtimeTypes.js";
import type { ExecutionOptions, RuntimeNode } from "./runtimeTypes.js";
import {
  boundaryInspection,
  isStructuralProp,
  materialize,
  materializeConnection,
  snapshotRegistration,
  specializeCoreRegistration,
  validateCardinality,
  validateForEachWires,
  validateHierarchy,
} from "./runtimeMaterialize.js";
import { validateTopology } from "./runtimeTopology.js";
export { runtimeValueCopies } from "./runtimeValues.js";
import { RuntimeGraphRun } from "./runtimeGraphRun.js";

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
      ...(options.textures ? { textures: options.textures } : {}),
      pieces: options.pieces ?? new PieceMemory(),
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
    validateForEachWires(nodes, byId, connections);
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
  }
}

class Graph extends RuntimeGraphRun implements LoadedCascadeGraph {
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
            { type: definition.type, value: snapshot(node.props[name]), ...(definition.file ? { file: true as const } : {}) },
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
    this.edits += 1;
    node.inputs[inputName] = inputValue(
      value,
      definition,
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
    this.edits += 1;
    node.props[propName] = resolved;
    this.rebind(node, propName, resolved);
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
          inputValue(
            value,
            definition,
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
    this.edits += 1;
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
    this.edits += 1;
    this.frame = Math.max(MIN_FRAME, frame);
    this.animator.setFrame(this.frame);
    this.animator.resolveAll();
  }
  setFps(fps: number): void {
    if (!Number.isFinite(fps)) return;
    this.edits += 1;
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
    this.onLoopPass = options.onLoopPass;
    this.showsPiece = options.showsPiece;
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
    this.onLoopPass = undefined;
    this.showsPiece = undefined;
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
  subscribe(listener: (event: RuntimeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  getOutput(nodeId: string, outputName: string): unknown {
    return this.expose(this.requireNode(nodeId).outputs.get(outputName));
  }
  getGraphOutput(name: string): unknown {
    const node = this.graphOutputs.get(name);
    if (!node)
      misuse("runtime/graph-output-not-found", `Unknown graph output ${name}`);
    return this.getOutput(node.id, "output");
  }
  dispose(): Promise<void> {
    this.disposal ??= this.performDispose();
    return this.disposal;
  }
}

