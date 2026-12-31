import type { NodeDefinition, NodeExecute, TriggerEvent } from "@cascade/contracts";
import type { GpuRuns } from "./gpuRuns.js";
import type { RuntimeTextureStore } from "./textures.js";
import type { PieceMemory } from "./pieceMemory.js";
import type { PropBinding } from "./params/index.js";
import type { CacheKeyInfo } from "./nodeCache.js";
import type { PendingWrite } from "./autoCache.js";
import type { NodeNotice } from "./notices.js";
import type { MutableAbortSignal } from "./runtimeAbort.js";
import type {
  ConnectionInspection,
  DefinitionNodeRegistration,
  RuntimeCacheHit,
  RuntimeValuePolicy,
} from "./types.js";

/** What `cascade.core.Cache` nodes decided for the run in progress (see `planCaches`). */
export interface CachePlan {
  readonly info: Map<string, CacheKeyInfo>;
  readonly hits: Map<string, RuntimeCacheHit>;
  /** Upstream nodes a hit makes unnecessary. */
  readonly cut: Set<string>;
  /** Caches that pass the value through, with why. */
  readonly off: Map<string, string>;
  readonly cookMs: Map<string, number>;
  /** The automatic per-node cache (`host.autoCache`): keys, hits, and what this run cooked and will store. */
  readonly auto: { keys: Map<string, CacheKeyInfo>; hits: Map<string, RuntimeCacheHit>; writes: PendingWrite[] };
}
export const noCachePlan = (): CachePlan => ({ info: new Map(), hits: new Map(), cut: new Set(), off: new Map(), cookMs: new Map(), auto: { keys: new Map(), hits: new Map(), writes: [] } });

export interface RuntimeConnection extends ConnectionInspection {
  readonly kind: "data" | "trigger";
  readonly order: number;
  readonly variadicIndex?: number;
}
export interface RuntimeNode {
  readonly id: string;
  readonly moduleId: string;
  readonly parent?: string;
  readonly registration: DefinitionNodeRegistration;
  readonly definition: NodeDefinition;
  readonly inputs: Record<string, unknown>;
  /** Resolved values. A bound prop's entry is rewritten per frame. */
  readonly props: Record<string, unknown>;
  /**
   * The props that carry an expression or a keyframe channel, with the stored
   * value beside the binding.
   *
   * Kept rather than flattened, which is the reader defect this fixes:
   * `materialize` used to take `saved.value` and drop the rest, so a
   * definition-v1 prop's animation existed in the file, was parsed, and was
   * then discarded — offline the parameter was whatever number the last save
   * happened to catch it at.
   */
  readonly bindings: Record<string, PropBinding>;
  /**
   * Names this node stored under the legacy `params` key, which this runtime
   * does not read. Kept only so preflight can say so — see `strayParams`.
   */
  readonly strayParams: readonly string[];
  /** Names stored under `props` that the definition does not declare, so their
   *  values were dropped on the way in — see `unknownProps`. */
  readonly unknownProps: readonly string[];
  readonly outputs: Map<string, unknown>;
  /** Pass inputs through instead of cooking. Only ever true with `texture` outputs, so no older graph changes. */
  readonly bypassed: boolean;
  execute?: NodeExecute;
  /** With an optional gpu: how this run's cache keys say it draws, and how its outputs were drawn. See `drawnOn.ts`. */
  plannedOn?: string;
  drew?: string;
  /** What was said of the outputs it holds. After a cache hit, by the nodes behind it too; on a loop, by its body. */
  notices: NodeNotice[];
  /** What the last execution saw, for `run({ reuse: true })`. */
  lastCook?: { readonly inputs: readonly unknown[]; readonly props: readonly unknown[]; /** The cache key its outputs belong to, and whether they came from the cache. */ readonly key?: string; readonly hit?: boolean };
}
export interface QueuedTrigger {
  readonly nodeId: string;
  readonly inputName: string;
  readonly event: TriggerEvent;
}
export interface ActiveRun {
  readonly runId: string;
  readonly signal: MutableAbortSignal;
  reason?: string;
}
/** How a graph executes: see `CreateRuntimeOptions`. */
export interface ExecutionOptions {
  readonly values: RuntimeValuePolicy;
  readonly concurrency: number;
  /** Lane limit for `ioBound` nodes; 0 means they share `concurrency`. */
  readonly ioLanes?: number;
  /** Told how many `ioBound` nodes are cooking, each time that changes. */
  readonly onIoActive?: (active: number) => void;
  readonly nodeScope?: <T>(nodeId: string, run: () => T) => T;
  readonly gpuRuns?: GpuRuns;
  readonly textures?: RuntimeTextureStore;
  readonly pieces?: PieceMemory;
}
export const SERIAL_EXECUTION: ExecutionOptions = { values: "freeze", concurrency: 1 };
