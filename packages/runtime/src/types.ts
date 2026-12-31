import type { GpuRuns } from "./gpuRuns.js";
import type { RuntimeTextureStore } from "./textures.js";
import type { PieceMemory } from "./pieceMemory.js";
import type {
  AssetCapability,
  AssetRef,
  CascadeAbortSignal,
  CascadeDocument,
  CascadePreset,
  Diagnostic,
  FileCapability,
  ImageRef,
  JsonValue,
  MediaCapability,
  NodeDefinition,
  NodeExecute,
  ProgressReporter,
  PythonCapability,
  SerializableValue,
  ShellCapability,
  TextureHandle,
  GpuCapability,
} from "@cascade/contracts";

export type {
  CascadeDocument,
  CascadeDocumentAnnotation,
  CascadeDocumentConnection,
  CascadeDocumentNode,
  CascadePreset,
} from "@cascade/contracts";

export interface DefinitionNodeRegistration<
  D extends NodeDefinition = NodeDefinition,
> {
  readonly kind: "definition-v1";
  readonly moduleId: string;
  readonly definition: D;
  /** Selects the implementation for the concrete host running the graph. */
  readonly loadExecute: (
    environment: "browser" | "server",
  ) => Promise<NodeExecute<D>>;
  /** All the code behind the executor, imports included, for the automatic cache key; without it the executor's own text stands in. */
  readonly loadCode?: () => Promise<string>;
}
export type NodeRegistration = DefinitionNodeRegistration;

export interface RuntimeCapabilities {
  readonly files?: FileCapability;
  readonly assets?: AssetCapability;
  readonly media?: MediaCapability;
  readonly python?: PythonCapability;
  readonly gpu?: GpuCapability;
  readonly shell?: ShellCapability;
  readonly serverBridge?: ServerBridgeCapability;
}
/** A stored `cascade.core.Cache` entry, as the host returns it. */
export interface RuntimeCacheHit {
  readonly value: unknown;
  readonly manifest: Readonly<Record<string, unknown>>;
  readonly path: string;
  readonly bytes: number;
}
export interface RuntimeCacheWrite {
  readonly value: unknown;
  readonly manifest: Readonly<Record<string, unknown>>;
  /** Kept by `cascade cache clear` unless forced. */
  readonly protect: boolean;
  /** Every node upstream: the host adds the files they read, and checks them on each hit. */
  readonly cone?: readonly string[];
}
/**
 * The host's side of `cascade.core.Cache`: content hashing and the entries
 * beside the graph (`<graph>.cache/<node>/<key>/`). The runtime does the key
 * arithmetic; this does the disk. `write` throws an error whose `code` is
 * `"cache/unstorable"` for a value that is not plain JSON (or file refs).
 */
export interface RuntimeCacheStore {
  digest(text: string): Promise<string>;
  /** Content hash of the file `ref` names (relative to the graph), or null when it is not a file. */
  hashFile(ref: string): Promise<string | null>;
  /** Names the code that makes values (engine version, source stamp); part of every automatic key, so an upgrade or an edit to a node never hits an old entry. */
  readonly engine?: string;
  /** Wraps one node's cook, so the host knows which files it reads. */
  track?<T>(node: { readonly id: string; readonly moduleId: string; readonly capabilities: readonly string[]; readonly optionalCapabilities?: readonly string[]; readonly plannedOn?: string; readonly execute?: object }, run: () => T): T;
  /** Called after a hit, so the store can keep the entries in use (eviction is least recently used). */
  touch?(nodeId: string, key: string): void;
  /** Called once a run has written, so the store can keep itself under its size cap. */
  trim?(): Promise<void>;
  read(nodeId: string, key: string): Promise<RuntimeCacheHit | null>;
  /**
   * Only on a store for a final, which reuses a result only when everything behind it is known.
   * Called when a Cache node will cook (`why` when the plan decided it); returns the reason, and tells the user.
   */
  finalCooks?(nodeId: string, why?: string): string;
  write(nodeId: string, key: string, entry: RuntimeCacheWrite): Promise<{ readonly path: string; readonly bytes: number; readonly created: string; /** The stored value, with file refs pointing into the entry; handed downstream in place of the incoming one. */ readonly value?: unknown }>;
}
export interface RuntimeHost {
  readonly environment: "browser" | "server";
  readonly capabilities: RuntimeCapabilities;
  /**
   * Capabilities for one node, for a host whose nodes do not all share a set
   * (libraries that each bring their own `assets`, say). What it returns replaces
   * `capabilities` for that node, nothing is merged; `undefined` means the node
   * takes `capabilities`. Preflight and every cook ask, so keep it cheap.
   * `serverBridge` is always read from `capabilities`.
   */
  readonly nodeCapabilities?: (node: { readonly id: string; readonly moduleId: string }) => RuntimeCapabilities | undefined;
  readonly modules: {
    resolve(moduleId: string): Promise<NodeRegistration | null>;
  };
  /** The graph file being run, absolute, when the host knows it. Reaches nodes as `context.graphFile` so a cache can sit beside the graph. */
  readonly graphFile?: string;
  /** Where `cascade.core.Cache` keeps values. Without one a Cache node passes its value through and reports `off`. */
  readonly cache?: RuntimeCacheStore;
  /**
   * Every pure node keeps its outputs in `cache` under its Merkle key and a run
   * that finds them skips the cook. Off when absent. `minMs`: a node that cooked
   * faster than this is not worth a disk entry.
   */
  readonly autoCache?: { readonly minMs: number };
  now(): number;
  report(diagnostic: Diagnostic): void;
}
export interface ServerBridgeCapability {
  execute(
    request: BridgeExecutionRequest,
    options: { signal: CascadeAbortSignal; progress: ProgressReporter },
  ): Promise<BridgeExecutionResult>;
}
export interface BridgeExecutionRequest {
  readonly moduleId: string;
  readonly nodeId: string;
  readonly inputs: Readonly<
    Record<string, SerializableValue | AssetRef | ImageRef>
  >;
  readonly props: Readonly<Record<string, SerializableValue>>;
}
export interface BridgeExecutionResult {
  readonly outputs: Readonly<
    Record<string, SerializableValue | AssetRef | ImageRef>
  >;
  readonly diagnostics: readonly Diagnostic[];
}

export type GraphState = "ready" | "running" | "cancelling" | "disposed";
export type RunTarget =
  | { readonly kind: "all" }
  | { readonly kind: "node"; readonly nodeId: string }
  | {
      readonly kind: "output";
      readonly nodeId: string;
      readonly outputName: string;
    };
/** One finished pass of a loop: a For Each piece or a Feedback step, of a box or an open-canvas block. */
export interface LoopPass {
  /** The box, or the block's Loop End. */
  readonly loopId: string;
  readonly kind: "piece" | "step";
  /** From 0. */
  readonly index: number;
  readonly count: number;
}
export interface RunOptions {
  readonly target?: RunTarget;
  readonly signal?: CascadeAbortSignal;
  readonly runId?: string;
  /**
   * The frame to resolve animated parameters at — a keyframe channel is
   * sampled here and `$F`/`$FF`/`$T` are derived from it. Fractional frames
   * are kept. Omitted leaves the graph on the frame it is already on.
   *
   * A value the caller states rather than a clock the runtime reads: same
   * graph plus same frame gives the same output, which is what makes an
   * offline render reproducible.
   */
  readonly frame?: number;
  /** Frames per second, for `$FPS` and for `$T`. Default 30. */
  readonly fps?: number;
  /**
   * Keep the outputs of nodes whose inputs and props did not change since
   * their last cook, instead of cooking the whole selection again. For hosts
   * that re-run on every edit, such as an exported editor.
   *
   * `"strict"` also cooks every node downstream of one that cooked: equal
   * inputs are not trusted when they come from a node that just ran, because
   * a node that writes a fixed path and outputs the same path string would
   * otherwise leave its consumers on the previous file. `cascade run
   * --frames` uses it, so a frame re-cooks only what that frame changed.
   */
  readonly reuse?: boolean | "strict";
  /**
   * Return once the nodes have cooked, with the automatic cache entries still
   * being written; `settleCacheWrites()` waits for them. For a host that saves the
   * outputs meanwhile (`cascade run`: a final PNG encode and the entries overlap).
   */
  readonly deferCacheWrites?: boolean;
  /**
   * A node whose every reader is an automatic cache hit is not cooked: its
   * values are not needed and the hit already holds what it fed. Only for a
   * host that reads the outputs of nodes nothing downstream consumes (`cascade
   * run` with no --node/--out-node): a skipped node has no outputs to show.
   */
  readonly skipHitCones?: boolean;
  /**
   * Called after each pass of every loop, while the nodes inside still hold
   * that pass's outputs: `getOutputs(id)` reads them there, and they are gone
   * at the next pass. For a host that shows one piece of a loop. It only
   * watches: what it throws is reported to the host, and the run goes on. A
   * texture read here must be rooted in the host's store to outlive the pass.
   */
  readonly onLoopPass?: (pass: LoopPass) => void;
  /**
   * Whether the host shows this piece, for a host with `onLoopPass`. An
   * unchanged piece is not cooked again, so the nodes inside hold a pass's
   * outputs only for the pieces this says yes to, and the last. Without it, a
   * host that watches passes has every piece cooked.
   */
  readonly showsPiece?: (loopId: string, index: number, count: number) => boolean;
}
export interface RunResult {
  readonly runId: string;
  readonly status: "completed" | "cancelled" | "failed";
  readonly outputs: ReadonlyMap<string, ReadonlyMap<string, unknown>>;
  readonly diagnostics: readonly Diagnostic[];
  readonly timings: Readonly<{
    startedAt: number;
    finishedAt: number;
    durationMs: number;
  }>;
}
export interface PortInspection {
  readonly kind: "data" | "trigger";
  readonly type: string;
  readonly connected: boolean;
  readonly value?: unknown;
}
export interface PropInspection {
  readonly type: string;
  readonly value: unknown;
  /** The value is a project path, so an export has to carry the file. */
  readonly file?: true;
}
export interface NodeInspection {
  readonly id: string;
  readonly moduleId: string;
  readonly runsOn: NodeDefinition["runsOn"];
  readonly parent?: string;
  readonly inputs: Readonly<Record<string, PortInspection>>;
  readonly outputs: Readonly<Record<string, PortInspection>>;
  readonly props: Readonly<Record<string, PropInspection>>;
}
export interface ConnectionInspection {
  readonly source: Readonly<{ nodeId: string; outputName: string }>;
  readonly target: Readonly<{ nodeId: string; inputName: string }>;
}
export interface GraphInspection {
  readonly state: GraphState;
  readonly interface: Readonly<{
    inputs: Readonly<Record<string, GraphBoundaryInspection>>;
    outputs: Readonly<Record<string, GraphBoundaryInspection>>;
  }>;
  readonly nodes: readonly NodeInspection[];
  readonly connections: readonly ConnectionInspection[];
  readonly diagnostics: readonly Diagnostic[];
}
export interface GraphBoundaryInspection {
  readonly nodeId: string;
  readonly type: string;
}
export type RuntimeEvent =
  | {
      readonly type: "run:start";
      readonly runId: string;
      readonly target: RunTarget;
    }
  | {
      readonly type: "node:start";
      readonly runId: string;
      readonly nodeId: string;
    }
  | {
      readonly type: "node:progress";
      readonly runId: string;
      readonly nodeId: string;
      readonly progress?: number;
      readonly message?: string;
      readonly detail?: JsonValue;
    }
  | {
      readonly type: "trigger:queued";
      readonly runId: string;
      readonly nodeId: string;
      readonly inputName: string;
      readonly event: import("@cascade/contracts").TriggerEvent;
    }
  | {
      readonly type: "trigger:delivered";
      readonly runId: string;
      readonly nodeId: string;
      readonly inputName: string;
      readonly event: import("@cascade/contracts").TriggerEvent;
    }
  | {
      readonly type: "node:output";
      readonly runId: string;
      readonly nodeId: string;
      readonly outputName: string;
      readonly value: unknown;
    }
  | {
      readonly type: "node:complete";
      readonly runId: string;
      readonly nodeId: string;
      /** The outputs came from a cache entry; the node did not cook. */
      readonly cached?: boolean;
    }
  | {
      /** The GPU device was lost, and these nodes' textures with it. Run again: they cook again, even with `reuse`. */
      readonly type: "textures:lost";
      readonly nodeIds: readonly string[];
    }
  | {
      readonly type: "diagnostic";
      readonly runId?: string;
      readonly diagnostic: Diagnostic;
    }
  | {
      readonly type: "run:cancel";
      readonly runId: string;
      readonly reason?: string;
    }
  | { readonly type: "run:complete"; readonly result: RunResult };
/**
 * What the runtime does with a value a node hands to `outputs.x.set()`.
 *
 * - `"freeze"` (default): checked and deep-frozen in place, never copied. A
 *   node that mutates its output after handing it over, or mutates an input,
 *   throws instead of corrupting another node's view.
 * - `"trust"`: checked at the top level only and shallow-frozen; nested
 *   contents are the producer's word. For headless runs (`cascade run`), where
 *   a 1M-point array walked every frame was most of the frame.
 *
 * Either way nothing is cloned on the way through: reading an output back
 * (`getOutputs`, `inspect`, `node:output`) hands out the same frozen value.
 */
export type RuntimeValuePolicy = "freeze" | "trust";
export interface CreateRuntimeOptions {
  readonly host: RuntimeHost;
  readonly nodes?: readonly NodeRegistration[];
  /** See `RuntimeValuePolicy`. Default `"freeze"`. */
  readonly values?: RuntimeValuePolicy;
  /**
   * How many nodes one run may cook at once (default 1: one after another).
   * Nodes still START in topological order, a node only once everything it
   * reads has completed, so the `node:start` sequence and the outputs are the
   * same as a serial run; only completions interleave. Feedback containers,
   * trigger-wired and GPU nodes always cook alone.
   */
  readonly concurrency?: number;
  /**
   * How many nodes with `ioBound: true` in their definition may cook at once,
   * counted apart from `concurrency`. Unset, they share `concurrency`. Start
   * order is still topological.
   */
  readonly ioLanes?: number;
  /** Called with the number of `ioBound` nodes cooking, whenever it changes. */
  readonly onIoActive?: (active: number) => void;
  /**
   * Wraps each node's execute. A Node host uses it to carry the node id
   * through the cook's async work (AsyncLocalStorage), so a stage call or a
   * log line is attributed to its node when several cook at once.
   */
  readonly nodeScope?: <T>(nodeId: string, run: () => T) => T;
  /**
   * Opt-in GPU run fusion: consecutive GPU-capable image nodes cook as one run
   * (see `gpuRuns.ts`). Unset, every node cooks on its own kernels.
   */
  readonly gpuRuns?: GpuRuns;
  /**
   * The store for textures on wires, when one must outlive the graph that made
   * it. The graph's values keep their textures until it is disposed; after that
   * only what the store's own `roots` reach, or `holdTexture` holds, stays. The
   * host disposes the store, and hears of a lost device from the store's
   * `onLost` in place of a `textures:lost` event. Unset, each graph has its own
   * store and frees every texture it made when it is disposed.
   */
  readonly textures?: RuntimeTextureStore;
  /**
   * What loops over pieces remember between cooks, when it must outlive this
   * runtime. One per document: loops are told apart by node id. Unset, the
   * runtime has its own.
   */
  readonly pieces?: PieceMemory;
}
export interface CascadeRuntime {
  registerNode(registration: NodeRegistration): void;
  load(document: CascadeDocument): Promise<LoadedCascadeGraph>;
  dispose(): Promise<void>;
}
export interface LoadedCascadeGraph {
  readonly state: GraphState;
  /**
   * Host-aware static gate: the diagnostics `run` would raise before executing
   * anything, collected instead of thrown. This is what lets a validator see a
   * missing capability, which is a fault it was previously blind to.
   */
  preflight(): readonly Diagnostic[];
  inspect(): GraphInspection;
  setInput(nodeId: string, inputName: string, value: unknown): Promise<void>;
  setGraphInput(name: string, value: unknown): Promise<void>;
  setProp(nodeId: string, propName: string, value: unknown): Promise<void>;
  applyPreset(preset: CascadePreset): Promise<void>;
  trigger(
    nodeId: string,
    inputName: string,
    payload?: JsonValue,
    options?: Readonly<{ signal?: CascadeAbortSignal; runId?: string }>,
  ): Promise<RunResult>;
  run(options?: RunOptions): Promise<RunResult>;
  /**
   * Move the graph's clock without cooking. Animated parameters re-resolve
   * immediately, so `inspect()` reports them at this frame.
   */
  setFrame(frame: number): void;
  setFps(fps: number): void;
  getFrame(): number;
  getFps(): number;
  /** Wait for the cache entries a `deferCacheWrites` run left being written. */
  settleCacheWrites(): Promise<void>;
  cancel(reason?: string): void;
  subscribe(listener: (event: RuntimeEvent) => void): () => void;
  getOutput(nodeId: string, outputName: string): unknown;
  getGraphOutput(name: string): unknown;
  getOutputs(nodeId: string): ReadonlyMap<string, unknown>;
  dispose(): Promise<void>;
}
export interface NodeRuntimeHostOptions extends RuntimeCapabilities {
  readonly modules: RuntimeHost["modules"];
  readonly now?: () => number;
  readonly report?: (diagnostic: Diagnostic) => void;
}
export interface BrowserRuntimeHostOptions
  extends Omit<RuntimeCapabilities, "files" | "python" | "shell"> {
  readonly modules: RuntimeHost["modules"];
  readonly now?: () => number;
  readonly report?: (diagnostic: Diagnostic) => void;
}
export type BridgeSafeValue = SerializableValue | AssetRef | ImageRef;
export type BrowserLocalValue = BridgeSafeValue | TextureHandle;
