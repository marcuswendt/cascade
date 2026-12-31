/**
 * The loaded graph, layer 2 of 4: what a run decides before it cooks.
 * Which nodes hit a cache and where misses are written, which GPU runs fuse,
 * which nodes a feedback container owns, and the early-cutoff key for reuse.
 */
import { misuse, outputValue, sameJson, sameValues } from "./runtimeValues.js";
import { NO_GPU_RUNS, planGpuRuns, type GpuRunPlan } from "./gpuRuns.js";
import { nodeSeed } from "./seed.js";
import { drawnOn, isOffKey } from "./drawnOn.js";
import { optionalGpu } from "./gpu.js";
import { CACHE_MODULE, exclusiveCone, keyCaches } from "./nodeCache.js";
import type { CacheKeyInfo, CacheNodeView } from "./nodeCache.js";
import { addNotices, type NodeNotice } from "./pieceMemory.js";
import { callsStage, isBoundaryModule, planAutoCache, pureCapabilities } from "./autoCache.js";
import { capabilitiesFor, isRemote } from "./runtimePreflight.js";
import { isLoopContainer, nearestBox, nearestLoop } from "./runtimeTopology.js";
import { textureAlive, texturesIn } from "./textures.js";
import { noCachePlan } from "./runtimeTypes.js";
import type { CachePlan, RuntimeNode } from "./runtimeTypes.js";
import { integerProp, readsBundleFields } from "./runtimeTopology.js";
import { RuntimeGraphBase } from "./runtimeGraphBase.js";

export abstract class RuntimeGraphPlan extends RuntimeGraphBase {
  /** Chains of fusable image nodes for this run, or none when fusion is off or the run is a reuse or trigger run. */
  protected planFusion(ordered: readonly RuntimeNode[], off: boolean): GpuRunPlan {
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
  /**
   * Keys every `cascade.core.Cache` in the run, probes the host's store, and
   * decides which upstream nodes a hit makes unnecessary. Runs before anything
   * cooks, so a read-only miss fails the run before any work is spent (a final cooks it instead).
   */
  protected async planCaches(ordered: readonly RuntimeNode[]): Promise<CachePlan> {
    const plan = noCachePlan();
    const caches = ordered.filter((node) => node.moduleId === CACHE_MODULE);
    const automatic = !!this.host.autoCache && !!this.host.cache;
    if (!caches.length && !automatic) return plan;
    const store = this.host.cache;
    if (!store) {
      for (const cache of caches) plan.off.set(cache.id, "this run uses no cache (--no-cache, or a host without a store)");
      return plan;
    }
    // Cheap decisions first, no hashing: which nodes could ever be stored (module capability, per module).
    const codeOf = new Map<string, { source: string; stage: boolean }>();
    // What a Cache node's key says of the code upstream of it: the engine and each module's own code.
    const stamps = new Map<string, string>();
    for (const node of ordered)
      if (node.execute && !codeOf.has(node.moduleId)) {
        const source = (await node.registration.loadCode?.()) ?? node.execute.toString();
        codeOf.set(node.moduleId, { source, stage: callsStage(node.execute) });
        stamps.set(node.moduleId, await store.digest(`${store.engine ?? ""}\n${source}`));
      }
    const candidates = automatic
      ? ordered.map((node) => {
          // The code and its runStage scan are per module, not per node.
          const code = codeOf.get(node.moduleId);
          const pure = !!code && !this.isRemote(node) && pureCapabilities(node.definition.capabilities) && !readsBundleFields(node) && !code.stage;
          const outputs = Object.values(node.definition.outputs ?? {});
          return {
            id: node.id,
            moduleId: node.moduleId,
            pure,
            stores: pure && node.moduleId !== CACHE_MODULE && !isBoundaryModule(node.moduleId) && outputs.some((port) => port.kind === "data") &&
              !outputs.some((port) => port.kind === "data" && port.type === "texture"),
            source: code?.source ?? "",
          };
        })
      : [];
    // A graph where nothing can be stored and no Cache node exists plans nothing.
    if (!caches.length && !candidates.some((candidate) => candidate.stores)) return plan;
    const triggerPort = (node: RuntimeNode) =>
      [...Object.values(node.definition.inputs ?? {}), ...Object.values(node.definition.outputs ?? {})].some((port) => port.kind === "trigger");
    const insideLoop = this.loopDescendants();
    const views = new Map<string, CacheNodeView>();
    const wires = (id: string, name: string, as: string) =>
      (this.dataConnectionsByInput.get(`${id}\0${name}`) ?? []).map((connection) => ({
        input: as,
        nodeId: connection.source.nodeId,
        output: connection.source.outputName,
      }));
    // Asked before anything cooks, as the keys are: a node that draws on the card when there is one.
    const drawn = new Map<string, string>();
    for (const node of ordered) {
      if (!node.definition.optionalCapabilities?.includes("gpu")) continue;
      node.plannedOn = drawnOn(await optionalGpu(capabilitiesFor(this.host, node).gpu, node.id));
      drawn.set(node.id, `${node.plannedOn}@${node.definition.version ?? 1}`);
    }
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
        props: node.bypassed ? { ...node.props, "cascade:bypassed": true } : node.props,
        inputs,
        seed: nodeSeed(this.seed, node.id),
        sources,
        code: stamps.get(node.moduleId) ?? store.engine ?? "",
        ...(drawn.has(node.id) ? { drawn: drawn.get(node.id) } : {}),
        stateful: isLoopContainer(node) || insideLoop.has(node.id) || triggerPort(node),
      });
    }
    const keys = caches.length ? await keyCaches(views, caches.map((node) => node.id), store) : new Map<string, CacheKeyInfo>();
    const hitInfo = new Map<string, CacheKeyInfo>();
    for (const cache of caches) {
      const info = keys.get(cache.id)!;
      if (info.unsupported) {
        plan.off.set(cache.id, `cannot key the upstream graph: ${info.unsupported}`);
        store.finalCooks?.(cache.id, `its input cannot be keyed: ${info.unsupported}`);
        continue;
      }
      plan.info.set(cache.id, info);
      const mode = String(cache.props.mode ?? "auto");
      if (mode === "rebuild") {
        store.finalCooks?.(cache.id, "its mode is rebuild");
        continue;
      }
      const hit = await store.read(cache.id, info.key);
      if (hit) {
        plan.hits.set(cache.id, hit);
        hitInfo.set(cache.id, info);
        continue;
      }
      const why = store.finalCooks?.(cache.id);
      if (mode !== "read-only") continue;
      // A final cooks what it cannot vouch for, and a read-only node still stores nothing.
      if (why !== undefined) {
        store.finalCooks?.(cache.id, why);
        plan.off.set(cache.id, `this final cooked it: ${why}`);
      } else
        misuse("runtime/cache-miss", `${cache.id} is read-only and nothing is stored for key ${info.key}. Something before it, or Cascade itself, may have changed since it was stored: set mode to auto or rebuild to store it again`);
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
  protected async finishCache(node: RuntimeNode, pending: Map<string, unknown>): Promise<void> {
    const plan = this.cachePlan;
    const mode = String(node.props.mode ?? "auto");
    const status = (value: Record<string, unknown>) =>
      outputValue(value, { type: "any" }, `${node.id}.cache`, this.values);
    const info = plan.info.get(node.id);
    // Only the main order is planned: a cache in a loop body has no key, and its value changes every pass.
    const off = plan.off.get(node.id) ?? (!info ? "it is inside a loop, which runs it once per pass"
      : this.offKey(node.id, info.cone) ? "a node upstream did not draw as the key says (the graphics card failed or changed)" : undefined);
    if (off !== undefined || !info) {
      if (off) this.host.cache?.finalCooks?.(node.id, off);
      pending.set("cache", status({ state: "off", cached: false, mode, reason: off }));
      return;
    }
    if (texturesIn(pending.get("value")).length) {
      this.host.cache?.finalCooks?.(node.id, "its value is a GPU texture");
      pending.set("cache", status({ state: "uncacheable", cached: false, mode, key: info.key, reason: "a GPU texture is never written to disk; cache the image made from it" }));
      return;
    }
    const seconds = Math.round(([...info.cone].reduce((total, id) => total + (plan.cookMs.get(id) ?? 0), 0) + (plan.cookMs.get(node.id) ?? 0))) / 1000;
    const protect = node.props.protect === true;
    try {
      const written = await this.host.cache!.write(node.id, info.key, {
        value: pending.get("value"),
        protect,
        cone: info.cone,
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
          ...this.noticesBehind(node.id, info.cone),
        },
      });
      if (written.value !== undefined) pending.set("value", outputValue(written.value, { type: "any" }, `${node.id}.value`, this.values));
      pending.set("cache", status({ state: mode === "rebuild" ? "rebuilt" : "computed", cached: true, mode, key: info.key, path: written.path, bytes: written.bytes, created: written.created, seconds }));
    } catch (error) {
      if ((error as { code?: string }).code !== "cache/unstorable") throw error;
      pending.set("cache", status({ state: "uncacheable", cached: false, mode, key: info.key, reason: (error as Error).message }));
    }
  }

  /**
   * For an entry's manifest: what was said of its value, by the node and by all
   * behind it, since a hit skips those. A cut node holds an older run's notices;
   * the hit that cut it holds this run's.
   */
  protected noticesBehind(id: string, cone: readonly string[]): { notices?: readonly NodeNotice[] } {
    const notices: NodeNotice[] = [];
    for (const one of [id, ...cone]) if (!this.cachePlan.cut.has(one)) addNotices(notices, this.byId.get(one)?.notices ?? []);
    return notices.length ? { notices } : {};
  }

  /** Whether a node, or one its key is built from, drew otherwise than the key says: nothing is stored then. */
  protected offKey(id: string, cone: readonly string[]): boolean {
    return [id, ...cone].some((one) => isOffKey(this.byId.get(one)));
  }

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
  protected feedsFrom(node: RuntimeNode, cooked: ReadonlySet<string>): boolean {
    for (const name of Object.keys(node.definition.inputs ?? {})) {
      for (const connection of this.dataConnectionsByInput.get(`${node.id}\0${name}`) ?? [])
        if (cooked.has(connection.source.nodeId)) return true;
    }
    if (node.moduleId === "cascade.core.Input" && node.parent && cooked.size) return true;
    if (node.moduleId === "cascade.core.Subnet")
      for (const child of this.nodes) if (child.parent === node.id && cooked.has(child.id)) return true;
    return false;
  }
  /** Remembers what a node's outputs were made from, for `reusable` in the next run. */
  protected noteCook(node: RuntimeNode): void {
    const { hits, info, auto } = this.cachePlan;
    node.lastCook = { ...this.cookKey(node), key: (info.get(node.id) ?? auto.keys.get(node.id))?.key, hit: hits.has(node.id) || auto.hits.has(node.id) };
  }
  protected reusable(node: RuntimeNode): boolean {
    const last = node.lastCook;
    if (!last || this.isRemote(node) || isLoopContainer(node)) return false;
    if (Object.values(node.definition.inputs ?? {}).some((input) => input.kind === "trigger")) return false;
    if (Object.values(node.definition.outputs ?? {}).some((output) => output.kind === "trigger")) return false;
    // Nothing before a hit cooks, so its inputs say nothing: only the key tells whether it holds this value.
    const { hits, info, auto } = this.cachePlan;
    if (hits.has(node.id) || auto.hits.has(node.id)) return last.key !== undefined && last.key === (info.get(node.id) ?? auto.keys.get(node.id))?.key;
    if (last.hit) return false;
    // A lost device took the pixels: the maker has to cook again.
    if (this.textures)
      for (const value of this.wiredTextures(node))
        if (texturesIn(value).some((handle) => !textureAlive(handle))) return false;
    const next = this.cookKey(node);
    return sameValues(last.inputs, next.inputs, Object.is) && sameValues(last.props, next.props, sameJson);
  }
  protected cookKey(node: RuntimeNode): { inputs: unknown[]; props: unknown[] } {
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
  /** Every node under any loop container, of either kind: the main order leaves them out. */
  protected loopDescendants(): Set<string> {
    const inside = new Set<string>();
    for (const node of this.nodes)
      if (nearestLoop(node, this.loops)) inside.add(node.id);
    return inside;
  }

  /** The nearest Feedback box around the node, or undefined. */
  protected enclosingFeedback(node: RuntimeNode): string | undefined {
    return nearestBox(node, this.loops, "feedback")?.id;
  }
}
