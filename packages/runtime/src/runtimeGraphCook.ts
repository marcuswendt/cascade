/**
 * The loaded graph, layer 3 of 4: cooking one node. Resolve its inputs and
 * props, run its execute with the declared capabilities, commit outputs,
 * and step a feedback container through its inner nodes.
 */
import { selectBundleFields, type JsonValue, type NodeCapabilityName, type TriggerEvent } from "@cascade/contracts";
import { LoopPassError } from "./error.js";
import { outputValue, runtimeError, settle, snapshot } from "./runtimeValues.js";
import { gpuLimitShortfall, isGpuHost, optionalGpu } from "./gpu.js";
import { drawnOn, OFF_KEY } from "./drawnOn.js";
import { nodeSeed, seededRandom } from "./seed.js";
import { CACHE_MODULE } from "./nodeCache.js";
import { addNotices, storedNotices } from "./notices.js";
import { MutableAbortSignal, bindShellToRun } from "./runtimeAbort.js";
import { capabilitiesFor, isRemote } from "./runtimePreflight.js";
import type { LoopRecord } from "./pieceMemory.js";
import { loopSignature } from "./pieceSignature.js";
import type { RuntimeNode } from "./runtimeTypes.js";
import { insideLoop, integerProp, loopKind, loopPieceEnd, LOOP_END_MODULE, LOOP_PIECE_MODULE, nearestBox, nearestLoop, readsBundleFields, topological } from "./runtimeTopology.js";
import { RuntimeGraphPlan } from "./runtimeGraphPlan.js";
import { bypassTextures, carriesTextures, texturesIn, type TextureCook } from "./textures.js";

/**
 * One loop's body: the nodes it cooks per pass, in dependency order, and the
 * output whose value is that pass's result. A box's result is its Output 0.
 */
export interface LoopBody {
  readonly ownerId: string;
  readonly nodes: readonly RuntimeNode[];
  readonly result?: { readonly nodeId: string; readonly outputName: string };
}

type Enqueue = (nodeId: string, inputName: string, payload: JsonValue | undefined, source: TriggerEvent["source"]) => void;

/** The node that reads the piece its For Each box is cooking. */
const PIECE_MODULE = "cascade.geo.Piece";
/** How long a loop's passes run before the event loop gets a turn, so a timer or a cancel can land. */
const YIELD_EVERY_MS = 50;
// The runtime compiles without DOM or Node typings; timers exist on every host that runs it.
declare function setTimeout(handler: () => void, ms: number): unknown;

function passError(error: unknown, nodeId: string, pass: { readonly kind: "piece" | "step"; readonly index: number }): unknown {
  if (error instanceof LoopPassError) return error;
  const detail = error instanceof Error ? error.message : String(error);
  return new LoopPassError(`${nodeId} failed on ${pass.kind} ${pass.index}: ${detail}`, nodeId, error, pass.index);
}

export abstract class RuntimeGraphCook extends RuntimeGraphPlan {
  protected async executeNode(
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
      const cook = () => this.cookNode(node, runId, signal, triggers, enqueue);
      const store = this.host.cache;
      const tracked = store?.track && !this.cachePlan.auto.hits.has(node.id)
        ? () => store.track!({ id: node.id, moduleId: node.moduleId, capabilities: node.definition.capabilities ?? [], optionalCapabilities: node.definition.optionalCapabilities ?? [], ...(node.plannedOn ? { plannedOn: node.plannedOn } : {}), ...(node.execute ? { execute: node.execute } : {}) }, cook)
        : cook;
      return await (scope ? scope(node.id, tracked) : tracked());
    } finally {
      this.cachePlan.cookMs.set(node.id, this.host.now() - began);
    }
  }
  protected async cookNode(...cook: [RuntimeNode, string, MutableAbortSignal, Record<string, TriggerEvent>, Enqueue]): Promise<void> {
    const wires: { cook?: TextureCook } = {};
    try {
      await this.cookInto(wires, ...cook);
    } finally {
      // Only now, with the outputs committed (or the cook failed or cancelled), may an old texture be recycled.
      this.pieceResults.delete(cook[0].id);
      wires.cook?.end();
    }
  }
  private async cookInto(
    wires: { cook?: TextureCook },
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
    const stands = autoHit ?? this.cachePlan.hits.get(node.id);
    // A new list each cook, so a late word from the last cook is not taken for this one's.
    const notices = (node.notices = stands ? storedNotices(stands.manifest) : []);
    this.tellNotices(runId, notices);
    if (autoHit) {
      node.drew = node.plannedOn;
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
    /**
     * `cascade.geo.Piece` reads the piece its For Each box is cooking, the same
     * way `Previous` reads the step, and `cascade.geo.LoopPiece` reads its own
     * Loop's. Outside a loop each falls through to its own execute, which
     * passes its geometry input through as piece 0 of 1.
     */
    if (node.moduleId === PIECE_MODULE || node.moduleId === LOOP_PIECE_MODULE) {
      const owner = node.moduleId === PIECE_MODULE
        ? nearestBox(node, this.loops, "foreach")
        : loopPieceEnd(node, this.dataConnectionsByInput.get(`${node.id}\0loop`)?.[0]?.source.nodeId, this.loops);
      const kind = owner ? loopKind(owner) : undefined;
      // A block in Feedback mode gives the last pass; in Pieces mode, the piece.
      const pass = owner && kind === "feedback" ? this.feedbackState.get(owner.id) : undefined;
      const piece = owner && kind === "foreach" ? this.pieceState.get(owner.id) : undefined;
      if (pass || piece) {
        node.outputs.set("geometry", pass ? pass.value : piece!.value);
        node.outputs.set("index", pass ? pass.step : piece!.index);
        node.outputs.set("count", pass ? pass.steps : piece!.count);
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
        // A block's End reads its Loop's input: the Loop is in the body, which has not run yet.
        if (node.moduleId === LOOP_END_MODULE && name === "loop") return [name, this.loopInput(node)];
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
    if (node.bypassed) {
      this.commitOutputs(node, runId, this.bypassOutputs(node, inputs));
      this.emit({ type: "node:complete", runId, nodeId: node.id });
      return;
    }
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
    const provided = node.definition.capabilities?.length ? capabilitiesFor(this.host, node) : {};
    const capabilityEntries: [NodeCapabilityName, unknown][] = [];
    for (const name of node.definition.capabilities ?? []) {
      const installed = provided[name];
      if (name === "gpu" && isGpuHost(installed)) {
        await installed.ensure();
        const gpu = installed.forNode(node.id);
        const shortfall = gpuLimitShortfall(node.id, node.definition.gpuLimits, gpu);
        if (shortfall) throw new Error(shortfall);
        wires.cook = this.textures?.begin(node.id, node.id, gpu, this.wiredInputs(node, inputs));
        capabilityEntries.push([name, wires.cook?.gpu ?? gpu]);
      } else {
        capabilityEntries.push([
          name,
          name === "shell"
            ? bindShellToRun(provided.shell, signal)
            : installed,
        ]);
      }
    }
    if (node.definition.optionalCapabilities?.includes("gpu")) {
      const gpu = await optionalGpu(capabilitiesFor(this.host, node).gpu, node.id);
      if (gpu) capabilityEntries.push(["gpu", gpu]);
      node.drew = drawnOn(gpu);
    } else node.drew = undefined;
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
      doNotCache: () => { node.drew = OFF_KEY; },
      warn: (message: string) => {
        addNotices(notices, [{ node: node.id, message }]);
        if (this.active?.runId === runId) this.tellNotices(runId, notices);
      },
      seed,
      // Fresh per cook: a node that draws N numbers draws the same N each time.
      random: seededRandom(seed),
      // Only a For Each box runs its contents per item, so only it is given the means to.
      ...(node.definition.container === "foreach" || node.moduleId === LOOP_END_MODULE
        ? { each: (items: readonly unknown[]) => this.eachPiece(node, runId, signal, enqueue, items) }
        : {}),
    } as never);
    if (signal.aborted) return;
    const feedbackEnd = node.moduleId === LOOP_END_MODULE && loopKind(node) === "feedback";
    if (node.definition.container === "feedback" || feedbackEnd) {
      // Resolved here rather than in the node's own execute, because the loop
      // needs the graph and a definition-v1 node is given only its own id.
      const feedback = await this.runFeedback(node, runId, signal, enqueue);
      if (signal.aborted) return;
      if (feedbackEnd) pendingData.set("geometry", feedback.result);
      else {
        pendingData.set("result", feedback.result);
        pendingData.set("history", feedback.history);
      }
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
    // Nor does a texture (a Switch passing one on): its maker cooks again.
    const wired = !!this.textures && [...pendingData.values()].some((value) => texturesIn(value).length > 0);
    if (!fusedRun && !wired && autoKey && this.host.autoCache && autoCook >= this.host.autoCache.minMs && !this.offKey(node.id, autoKey.cone)) {
      const write = { id: node.id, info: autoKey, outputs: Object.fromEntries(pendingData), seconds: Math.round(autoCook) / 1000, notices: this.noticesBehind(node.id, autoKey.cone) };
      this.cachePlan.auto.writes.push(write);
      if (!signal.aborted) this.autoWriter?.add(write);
    }
    this.commitOutputs(node, runId, pendingData);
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

  private commitOutputs(node: RuntimeNode, runId: string, pending: ReadonlyMap<string, unknown>): void {
    for (const [name, definition] of Object.entries(node.definition.outputs ?? {})) {
      const set = pending.has(name);
      // An output this cook did not set keeps its last value, except a texture:
      // its reader would take the last cook's picture for this one's.
      if (!set && !(definition.kind === "data" && definition.type === "texture" && node.outputs.has(name))) continue;
      const value = pending.get(name);
      if (set) node.outputs.set(name, value);
      else node.outputs.delete(name);
      // The stored value is already frozen (or trusted), so the event
      // carries it as is rather than a fresh copy nobody may read.
      this.emit({ type: "node:output", runId, nodeId: node.id, outputName: name, value: this.expose(value) });
    }
  }
  /** A bypassed node's outputs: textures by `bypassTextures`, any other from the input of the same name and type. */
  private bypassOutputs(node: RuntimeNode, inputs: Readonly<Record<string, unknown>>): Map<string, unknown> {
    // The body did not run, so a Loop End passes on what its Loop was given.
    if (node.moduleId === LOOP_END_MODULE) return new Map(inputs.loop === undefined ? [] : [["geometry", inputs.loop]]);
    const pending = new Map<string, unknown>();
    for (const [name, handle] of bypassTextures(node.definition, inputs)) if (handle) pending.set(name, handle);
    for (const [name, output] of Object.entries(node.definition.outputs ?? {})) {
      const input = node.definition.inputs?.[name];
      if (output.kind !== "data" || output.type === "texture" || input?.kind !== "data" || input.type !== output.type) continue;
      if (inputs[name] !== undefined) pending.set(name, outputValue(inputs[name], output, `${node.id}.${name}`, this.values));
    }
    return pending;
  }
  /** The inputs that may hold a texture, so a million points are not searched for one. */
  private wiredInputs(node: RuntimeNode, inputs: Readonly<Record<string, unknown>>): Record<string, unknown> {
    return Object.fromEntries(Object.entries(node.definition.inputs ?? {}).flatMap(([name, port]) =>
      port.kind === "data" && carriesTextures(port.type) ? [[name, inputs[name]]] : []));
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
  private orderCache?: { readonly runId: string; readonly order: readonly RuntimeNode[] };

  /** The main topological order, computed once per run: every loop body in the run reads it. */
  protected orderFor(runId: string): readonly RuntimeNode[] {
    if (this.orderCache?.runId !== runId)
      this.orderCache = { runId, order: topological(this.nodes, this.connections) };
    return this.orderCache.order;
  }

  /** A loop container's body: the nodes this run reaches whose nearest loop is it, in order, and its Output 0. */
  protected loopBody(owner: RuntimeNode, runId: string): LoopBody {
    const nodes = this.orderFor(runId).filter(
      (child) => this.runReachable.has(child.id) && nearestLoop(child, this.loops)?.id === owner.id,
    );
    if (owner.moduleId === LOOP_END_MODULE) {
      const wire = this.dataConnectionsByInput.get(`${owner.id}\0geometry`)?.[0];
      return {
        ownerId: owner.id,
        nodes,
        result: wire ? { nodeId: wire.source.nodeId, outputName: wire.source.outputName } : undefined,
      };
    }
    const sink = nodes.find(
      (child) =>
        child.parent === owner.id &&
        child.moduleId === "cascade.core.Output" &&
        integerProp(child.props.outputIndex) === 0,
    );
    return {
      ownerId: owner.id,
      nodes,
      result: sink ? { nodeId: sink.id, outputName: "output" } : undefined,
    };
  }

  /** A block's Loop input, read from outside: the Loop is in the body, which has not run yet. */
  protected loopInput(end: RuntimeNode): unknown {
    const wire = this.dataConnectionsByInput.get(`${end.id}\0loop`)?.[0];
    return wire ? this.dataInputValue(this.requireNode(wire.source.nodeId), "geometry") : undefined;
  }

  /**
   * One pass of a loop body: cooks its nodes in order and returns the result's
   * value. The loop keeps what carries between passes; this only runs the pass.
   */
  protected async runPass(
    body: LoopBody,
    runId: string,
    signal: MutableAbortSignal,
    enqueue: (
      nodeId: string,
      inputName: string,
      payload: JsonValue | undefined,
      source: TriggerEvent["source"],
    ) => void,
    pass: { readonly kind: "piece" | "step"; readonly index: number },
  ): Promise<unknown> {
    for (const child of body.nodes) {
      if (signal.aborted) break;
      try {
        await this.executeNode(child, runId, signal, {}, enqueue);
      } catch (error) {
        throw passError(error, child.id, pass);
      }
    }
    // The next pass clears its nodes' notices; the loop keeps them all.
    const { notices } = this.requireNode(body.ownerId);
    for (const child of body.nodes) addNotices(notices, child.notices);
    if (!body.result) return undefined;
    return this.requireNode(body.result.nodeId).outputs.get(body.result.outputName);
  }

  /**
   * What a loop awaits before each pass. A synchronous body only awaits
   * microtasks, which never let a timer or a Ctrl-C in, so once
   * `YIELD_EVERY_MS` has gone by this gives the event loop a turn.
   */
  private turnGiver(): () => Promise<void> | undefined {
    let since = this.host.now();
    return () => {
      if (this.host.now() - since < YIELD_EVERY_MS) return undefined;
      return new Promise<void>((resolve) => setTimeout(resolve, 0)).then(() => {
        since = this.host.now();
      });
    };
  }

  /**
   * A For Each box's pass over its pieces. For each item its body cooks once,
   * with the item readable through the piece node, and the results come back by
   * index. The body is built once; nothing carries from one piece to the next,
   * so the outputs of every node inside, nested loops' too, are cleared before a
   * piece. A piece the memory has the result of does not cook (`pieceMemory.ts`),
   * but the last one always does: the nodes inside are left holding its values.
   *
   * A cancelled run returns the results so far; the box must not commit them.
   */
  protected async eachPiece(
    owner: RuntimeNode,
    runId: string,
    signal: MutableAbortSignal,
    enqueue: (
      nodeId: string,
      inputName: string,
      payload: JsonValue | undefined,
      source: TriggerEvent["source"],
    ) => void,
    items: readonly unknown[],
  ): Promise<unknown[]> {
    const body = this.loopBody(owner, runId);
    const block = owner.moduleId === LOOP_END_MODULE;
    if (items.length > 0 && !body.result)
      throw runtimeError(
        block ? "runtime/loop-no-result" : "runtime/foreach-no-output",
        block
          ? `${owner.id} has nothing wired into its geometry input, so a piece has no result. Wire the body's result into it.`
          : `${owner.id} has no cascade.core.Output inside it, so a piece has no result. Add one and wire the piece's result into it.`,
      );
    // An unwired Output reads its input's default (null), which would look like a dropped piece. Checked once, here.
    if (!block && items.length > 0 && body.result && !(this.dataConnectionsByInput.get(`${body.result.nodeId}\0input`)?.length))
      throw runtimeError(
        "runtime/foreach-output-unwired",
        `${owner.id}'s Output ${body.result.nodeId} has nothing wired into it, so a piece has no result. Wire the piece's result into it.`,
      );
    const results: unknown[] = [];
    const kept = this.pieceResults.get(owner.id) ?? [];
    this.pieceResults.set(owner.id, kept);
    const giveTurn = this.turnGiver();
    const inside = this.orderFor(runId).filter((child) => this.runReachable.has(child.id) && insideLoop(child, owner, this.loops));
    const { memory } = this;
    const edits = this.edits;
    let record = this.openRecord(owner, inside, body, items.length);
    try {
      for (let index = 0; index < items.length; index += 1) {
        await giveTurn();
        if (signal.aborted) break;
        // An edit since the signature was taken: the rest cook as the graph is now.
        if (this.edits !== edits) record = undefined;
        const known = record && memory.find(record, index, items[index]);
        let value = known?.result;
        if (!known || index === items.length - 1 || this.showsPiece?.(owner.id, index, items.length)) {
          for (const child of inside) child.outputs.clear();
          this.pieceState.set(owner.id, { value: items[index], index, count: items.length });
          value = await this.runPass(body, runId, signal, enqueue, { kind: "piece", index });
          if (signal.aborted) break;
        } else {
          addNotices(owner.notices, known.notices);
          this.tellNotices(runId, known.notices);
        }
        if (value === undefined)
          throw runtimeError(
            "runtime/foreach-no-result",
            `${owner.id} piece ${index}: ${body.result!.nodeId} has no value for its output, so the piece has no result.${block ? "" : " Is the piece's result wired into the Output?"}`,
          );
        if (record && !known && this.edits === edits) memory.keep(record, index, items[index], value, body.nodes.flatMap((child) => child.notices));
        results.push(value);
        kept.push(value);
        this.passDone({ loopId: owner.id, kind: "piece", index, count: items.length });
      }
    } finally {
      this.pieceState.delete(owner.id);
    }
    if (record && !signal.aborted) memory.trim(record, items.length);
    return results;
  }

  /** What the memory has for this loop, or nothing when each piece must cook. */
  private openRecord(owner: RuntimeNode, inside: readonly RuntimeNode[], body: LoopBody, count: number): LoopRecord | undefined {
    // A host that watches the passes reads every piece's outputs, unless it says which piece it shows.
    if (this.textures || (this.onLoopPass && !this.showsPiece)) return undefined;
    return this.memory.open(owner.id, loopSignature(owner, inside, body.result, count, {
      loops: this.loops,
      connections: this.connections,
      common: [this.seed, this.values, this.host.environment, this.host.graphFile],
      output: (nodeId, name) => this.requireNode(nodeId).outputs.get(name),
      input: (nodeId, name) => this.dataInputValue(this.requireNode(nodeId), name),
    }));
  }

  protected async runFeedback(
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
    const block = node.moduleId === LOOP_END_MODULE;
    const initial = block ? this.loopInput(node) : this.dataInputValue(node, "initial");
    const count = block ? "passes" : "steps";
    const requested = this.dataInputValue(node, count);
    const steps = Math.max(0, Math.trunc(Number(requested ?? 0)));
    if (!Number.isFinite(steps))
      throw runtimeError(
        "runtime/feedback-steps",
        `${node.id}.${count} is not a finite number`,
      );

    // The step's result comes from the Output boundary at index 0, the same
    // convention a subnet uses. Checked before the loop so that a container
    // with no Output fails immediately rather than after simulating everything
    // and finding nothing to return.
    const body = this.loopBody(node, runId);
    if (steps > 0 && !body.result)
      throw runtimeError(
        block ? "runtime/loop-no-result" : "runtime/feedback-no-output",
        block
          ? `${node.id} has nothing wired into its geometry input, so a step has no result to carry. Wire the body's result into it.`
          : `${node.id} has no cascade.core.Output inside it, so a step has no result to carry. Add one and wire the step's result into it.`,
      );

    /**
     * How many step results to keep for the `history` output.
     *
     * Zero by default and read once, before the loop: a simulation that
     * quietly held every frame of its own geometry would be the difference
     * between a preview and a tab that runs out of memory, so keeping history
     * is something a graph asks for and bounds.
     */
    const keep = block ? 0 : Math.max(0, integerProp(node.props.history));
    const history: unknown[] = [];

    // Zero steps is the initial state, not a failure: frame zero of a
    // simulation is where it starts, and a graph that throws at the beginning
    // of the timeline is unusable.
    let carried = initial;
    const giveTurn = this.turnGiver();
    try {
      for (let step = 0; step < steps; step += 1) {
        await giveTurn();
        if (signal.aborted) break;
        this.feedbackState.set(node.id, { value: carried, step, steps, history });
        const value = await this.runPass(body, runId, signal, enqueue, { kind: "step", index: step });
        if (signal.aborted) break;
        carried = value;
        this.passDone({ loopId: node.id, kind: "step", index: step, count: steps });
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
}
