/**
 * Texture wires in Studio: one graph's GPU textures, and what a cook sees of them.
 *
 * Loaded on the first cook of a node with `texture` ports, never with the page:
 * import only its types, and reach it through `graph.textures`.
 */
import type { GpuCapability, NodeDefinition } from '@cascade/contracts';
import {
  bypassTextures,
  holdTexture,
  isTextureHandle,
  textureAlive,
  texturesIn,
  TextureStore,
} from '../../../packages/runtime/src/textures.js';
import type { RuntimeTextureStore } from '../../../packages/runtime/src/textures.js';
import type { GraphHost, GraphTextureCook, GraphTextureStore } from '../graphHost.js';
import { shownValue } from '../loopShown.js';
import type { Node } from '../Node.js';

/** Ports that can hold a texture. The rest are never walked: one may hold a million points. */
const mayHold = (type: string | undefined): boolean => !type || /^(texture|any|bundle|object|array)$|\./.test(type);

type Outputs = Record<string, { set?: (value: unknown) => void }>;

export class GraphTextures implements GraphTextureStore<Node> {
  private readonly store: TextureStore;
  /** The device each node last cooked on. */
  private readonly cookedOn = new WeakMap<Node, object>();
  private readonly watched = new WeakSet<object>();
  /** Inputs held for nodes without texture ports, until their outputs are committed. */
  private readonly held = new Set<{ readonly settled: () => boolean; readonly release: readonly (() => void)[] }>();
  private readonly unsubscribe: (() => void) | undefined;
  private queued = false;
  private closed = false;

  constructor(private readonly graph: GraphHost<Node>) {
    this.store = new TextureStore({
      roots: () => this.values(),
      has: (maker) => this.has(maker as Node),
      onLost: (makers) => { for (const maker of makers) (maker as Node).markDirty(); },
    });
    // A cook commits its outputs after its execute returned, so what they
    // replaced can only be freed once the scheduler has gone quiet.
    this.unsubscribe = graph.scheduler.subscribe?.(({ phase }) => {
      if (phase !== 'idle' || this.queued) return;
      this.queued = true;
      queueMicrotask(() => { this.queued = false; this.collect(); });
    });
  }

  /** Start a cook. `gpu` is given for a node with texture ports; any other only has its inputs held. */
  begin(
    node: Node,
    definition: NodeDefinition,
    gpu: GpuCapability | undefined,
    inputs: Readonly<Record<string, unknown>>,
    outputs: Outputs,
  ): GraphTextureCook {
    const settled = () => this.closed || node.cookState !== 'cooking';
    if (!gpu) {
      const release = Object.entries(definition.inputs ?? {})
        .flatMap(([name, port]) => port.kind === 'data' && mayHold(port.type) ? texturesIn(inputs[name]) : [])
        .filter(textureAlive)
        .map(holdTexture);
      return {
        finish: () => {},
        end: () => {
          if (!release.length) return;
          this.held.add({ settled, release });
          this.collect();
        },
      };
    }

    const cook = this.store.begin(node, node.id, gpu, inputs);
    this.watch(gpu.device);
    this.cookedOn.set(node, gpu.device);
    const signal = node.cookSignal;
    const unset = new Map<string, (value: unknown) => void>();
    for (const [name, port] of Object.entries(definition.outputs ?? {})) {
      const output = outputs[name];
      const set = output?.set;
      if (port.kind !== 'data' || port.type !== 'texture' || !set) continue;
      unset.set(name, set);
      output.set = (value) => {
        if (value !== undefined && value !== null && !isTextureHandle(value)) {
          throw new Error(`${node.id}.${name} is not a texture from outputTexture: set that handle, or pass an input texture on unchanged`);
        }
        unset.delete(name);
        set(value ?? undefined);
      };
    }
    return {
      gpu: cook.gpu,
      finish: () => {
        // A cook that timed out earlier must not clear what a newer one published.
        if (node.cookSignal === signal) for (const set of unset.values()) set(undefined);
      },
      end: () => cook.end(settled),
    };
  }

  /** This store for a run of a loop box, whose textures then outlive the run. `inside` finds the node a run's id stands for. */
  forRun(box: Node, inside: ReadonlyMap<string, Node>): RuntimeTextureStore {
    return {
      begin: (id, label, gpu, inputs) => {
        const cook = this.store.begin(inside.get(id) ?? box, label, gpu, inputs);
        this.watch(gpu.device);
        // The box is what cooks, so it is what a lost device has to start again.
        this.cookedOn.set(box, gpu.device);
        return cook;
      },
      addRoots: (roots) => this.store.addRoots(roots),
    };
  }

  /** What a bypassed node puts on its texture outputs. */
  bypass(node: Node, definition: NodeDefinition): ReadonlyMap<string, unknown> {
    return bypassTextures(definition, Object.fromEntries(node.inputs.map((port) => [port.name, port.value])));
  }

  /** Recycle or free what nothing in the graph holds any more. */
  collect(): void {
    for (const entry of this.held) {
      if (!entry.settled()) continue;
      this.held.delete(entry);
      for (const release of entry.release) release();
    }
    this.store.collect();
  }

  /** The graph closed. A cook still running keeps its textures until it ends. */
  dispose(): void {
    this.closed = true;
    this.unsubscribe?.();
    this.collect();
    this.store.dispose();
  }

  private has(node: Node): boolean {
    return this.graph.getNode(node.id) === node;
  }

  private *values(): Iterable<unknown> {
    for (const node of this.graph.nodes) {
      for (const port of node.outputs) if (mayHold(port.dataType)) { yield port.value; yield shownValue(node, port); }
      for (const port of node.inputs) if (mayHold(port.dataType)) yield port.value;
    }
  }

  /**
   * The store reports the makers whose textures died. A cook the loss caught
   * before it made one, or that failed because of it, has to be told as well.
   */
  private watch(device: GpuCapability['device']): void {
    if (this.watched.has(device)) return;
    this.watched.add(device);
    void device.lost?.then(() => {
      if (this.closed) return;
      for (const node of this.graph.nodes) {
        if (this.cookedOn.get(node) === device && (node.cookState === 'cooking' || node.cookState === 'error')) node.markDirty();
      }
    }).catch(() => {});
  }
}
