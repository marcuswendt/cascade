import { CACHE_MODULE, keyCaches } from "./nodeCache.js";
import type { CacheKeyInfo, CacheNodeView } from "./nodeCache.js";
import type { NodeNotice } from "./pieceMemory.js";
import type { RuntimeCacheHit, RuntimeCacheStore } from "./types.js";

/**
 * The automatic per-node cache: every pure node keeps its outputs under the
 * Merkle key `cascade.core.Cache` computes, and a later run, in another process,
 * finds them and does not cook the node.
 *
 * Pure means the node's values are a function of its wires, props, seed and the
 * files they name: it declares no capability but `assets` (no `files`, `shell`,
 * `python`, `gpu` or `media`: those write, spawn, time or reach out), it does not
 * read a wired bundle field (that resolves mid-run), it sits in no container and
 * has no trigger port. An impure node is not stored, and nothing downstream of
 * it is keyed either, because its values could change under the same key.
 *
 * Values that are not plain JSON plus file refs are uncacheable (the store says
 * so), never an error.
 */

/** A capability list that leaves the node pure. */
export function pureCapabilities(capabilities: readonly string[] | undefined): boolean {
  return (capabilities ?? []).every((name) => name === "assets");
}

/** Boundaries pass a value through: keyed (so what is inside a subnet can be), never stored themselves. */
export function isBoundaryModule(moduleId: string): boolean {
  return moduleId === "cascade.core.Subnet" || moduleId === "cascade.core.Input" || moduleId === "cascade.core.Output";
}

/**
 * A node calling `runStage` reaches Python code its own source lacks (the stage cache keys that): not cached here.
 * A host that compiled the node says so in `callsStage`: the call may be in a helper, or behind a wrapper.
 */
export function callsStage(execute: { toString(): string; readonly callsStage?: boolean }): boolean {
  return execute.callsStage === true || /\brunStage\b/.test(execute.toString());
}

export interface AutoCandidate {
  readonly id: string;
  /** The node can be keyed: pure and loaded. */
  readonly pure: boolean;
  /** The node's own outputs are worth storing: pure, with a data output, not a Cache. */
  readonly stores: boolean;
  readonly moduleId: string;
  /** Identifies the node's code: its compiled bundle, or else its executor's source text. */
  readonly source: string;
}

export interface AutoPlan {
  readonly keys: Map<string, CacheKeyInfo>;
  readonly hits: Map<string, RuntimeCacheHit>;
}

export async function planAutoCache(
  candidates: readonly AutoCandidate[],
  views: ReadonlyMap<string, CacheNodeView>,
  skip: ReadonlySet<string>,
  store: RuntimeCacheStore,
): Promise<AutoPlan> {
  const stamps = new Map<string, Promise<string>>();
  const stamp = (candidate: AutoCandidate) => {
    let known = stamps.get(candidate.moduleId);
    if (!known) stamps.set(candidate.moduleId, (known = store.digest(`${store.engine ?? ""}\n${candidate.moduleId}\n${candidate.source}`).then((hash) => hash.slice(0, 16))));
    return known;
  };
  const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]));
  const keyed = new Map<string, CacheNodeView>();
  for (const [id, view] of views) {
    const candidate = byId.get(id);
    // A node outside the run, or one that is not pure, poisons what reads it.
    // A Cache node is transparent: its value is the one reaching it.
    const pure = view.moduleId === CACHE_MODULE ? true : candidate?.pure === true;
    keyed.set(id, { ...view, stateful: view.stateful || !pure, ...(candidate && pure ? { code: await stamp(candidate) } : {}) });
  }
  // Decide before hashing: a node is keyed only when it and everything upstream
  // can be (no impure node, no Feedback, no trigger). No file is stat'ed otherwise.
  const supported = new Map<string, boolean>();
  const visiting = new Set<string>();
  const keyable = (id: string): boolean => {
    const known = supported.get(id);
    if (known !== undefined) return known;
    const view = keyed.get(id);
    if (!view || view.stateful || visiting.has(id)) return false;
    visiting.add(id);
    const ok = view.sources.every((source) => keyable(source.nodeId));
    visiting.delete(id);
    supported.set(id, ok);
    return ok;
  };
  const wanted = candidates.filter((candidate) => candidate.stores && !skip.has(candidate.id) && keyable(candidate.id)).map((candidate) => candidate.id);
  if (!wanted.length) return { keys: new Map(), hits: new Map() };
  const keys = new Map<string, CacheKeyInfo>();
  for (const [id, info] of await keyCaches(keyed, wanted, store)) if (!info.unsupported) keys.set(id, info);
  const hits = new Map<string, RuntimeCacheHit>();
  await Promise.all(
    [...keys].map(async ([id, info]) => {
      const hit = await store.read(id, info.key);
      if (hit && hit.value && typeof hit.value === "object" && "outputs" in hit.value) {
        hits.set(id, hit);
        store.touch?.(id, info.key);
      }
    }),
  );
  return { keys, hits };
}

export interface PendingWrite {
  readonly id: string;
  readonly info: CacheKeyInfo;
  readonly outputs: Record<string, unknown>;
  readonly seconds: number;
  /** For the manifest, as `noticesBehind` gives them. */
  readonly notices: { readonly notices?: readonly NodeNotice[] };
}

const AUTO_WRITE_LANES = 3;

/**
 * Writes what the run cooked, as it cooks: an entry is started when its node
 * completes (a few at a time), so the files, clones and index of the earlier
 * nodes are done while the later ones cook, and the end of the run waits only
 * for the last. Round 5: ten entries written after the last node were 364 ms of
 * a 1.9 s chain. A failure costs the entry, never the run.
 */
export class AutoWriter {
  private readonly queue: PendingWrite[] = [];
  private readonly seen = new Set<string>(); // one entry, one writer: its staging directory is shared
  private readonly running = new Set<Promise<void>>();

  constructor(private readonly store: RuntimeCacheStore, private readonly report: (message: string) => void) {}

  add(write: PendingWrite): void {
    const name = `${write.id}\0${write.info.key}`;
    if (this.seen.has(name)) return;
    this.seen.add(name);
    this.queue.push(write);
    this.pump();
  }

  /** Every entry started is written (or has failed); then the store trims. */
  async drain(): Promise<void> {
    while (this.running.size) await Promise.all([...this.running]);
    try { await this.store.trim?.(); }
    catch (error) { this.report(`Could not trim the cache: ${error instanceof Error ? error.message : error}`); }
  }

  private pump(): void {
    while (this.running.size < AUTO_WRITE_LANES && this.queue.length) {
      const job: Promise<void> = this.writeOne(this.queue.shift()!).then(() => {
        this.running.delete(job);
        this.pump();
      });
      this.running.add(job);
    }
  }

  private async writeOne(write: PendingWrite): Promise<void> {
    try {
      await this.store.write(write.id, write.info.key, {
        value: { outputs: write.outputs },
        protect: false,
        cone: write.info.cone,
        manifest: {
          format: "cascade.cache",
          version: 1,
          node: write.id,
          key: write.info.key,
          kind: "outputs",
          input: { files: write.info.files },
          engine: "auto",
          modules: write.info.modules,
          settings: {},
          cost: { paid: false, seconds: write.seconds },
          parents: [],
          ...write.notices,
        },
      });
    } catch (error) {
      if ((error as { code?: string }).code === "cache/unstorable") return;
      this.report(`Could not cache ${write.id}: ${error instanceof Error ? error.message : error}`);
    }
  }
}
