/**
 * Texture wires: who owns the GPU textures that travel between nodes.
 *
 * One store per graph, unless the host supplies one that outlives it. A cook writes into a texture nobody can see, then
 * publishes it; the one it replaces is recycled once no output, no running
 * cook and no outside hold reaches it. Reachability is read from the graph
 * (`roots`) rather than counted, so a bypassed node, a Switch or a Feedback
 * container that hands a texture on needs no bookkeeping of its own.
 *
 * Spares are shared by the whole graph, so a chain of same-sized nodes needs
 * one texture per output plus what one cook uses, not two per output.
 */
import type { GpuCapability, NodeDefinition, TextureHandle, TextureSpec } from "@cascade/contracts";

type Device = GpuCapability["device"];
type Texture = TextureHandle["texture"];

/** GPUTextureUsage: COPY_SRC | TEXTURE_BINDING, and RENDER_ATTACHMENT. */
const ALWAYS = 0x01 | 0x04;
const RENDER_ATTACHMENT = 0x10;

interface Slot {
  readonly texture: Texture;
  readonly key: string;
  readonly device: Device;
  readonly maker: unknown;
  readonly handle: TextureHandle;
  holds: number;
}

/** What a handle points at. Null once its texture was recycled or freed. */
const slots = new WeakMap<object, { slot: Slot | null; readonly id: number }>();
let nextId = 1;

/** A class instance, so the runtime passes it on untouched instead of copying it. */
class GraphTexture {
  constructor(
    readonly texture: Texture,
    readonly width: number,
    readonly height: number,
    readonly layers: number,
    readonly format: string,
  ) {
    slots.set(this, { slot: null, id: nextId++ });
    Object.freeze(this);
  }
  /** A description, never the texture. The id differs for every cook. */
  toJSON(): object {
    return { texture: slots.get(this)!.id, width: this.width, height: this.height, layers: this.layers, format: this.format };
  }
}

export function isTextureHandle(value: unknown): value is TextureHandle {
  return value instanceof GraphTexture;
}

/** Whether the handle still holds the pixels its maker wrote. */
export function textureAlive(handle: TextureHandle): boolean {
  return !!slots.get(handle)?.slot;
}

/** The device a live handle's texture belongs to. */
export function textureDevice(handle: TextureHandle): Device | undefined {
  return slots.get(handle)?.slot?.device;
}

/** Keep a texture unchanged for a reader outside the graph. Call the result to let go. */
export function holdTexture(handle: TextureHandle): () => void {
  const slot = slots.get(handle)?.slot;
  if (!slot) throw new Error("This texture was already recycled or freed; read the node's output again.");
  slot.holds++;
  let held = true;
  return () => {
    if (held) slot.holds--;
    held = false;
  };
}

/** The handles inside a plain container, remembered: a published value does not change. */
const contents = new WeakMap<object, readonly TextureHandle[]>();

/** Every texture handle in a value, at any depth of plain arrays and objects. */
export function texturesIn(value: unknown): readonly TextureHandle[] {
  if (value === null || typeof value !== "object") return [];
  if (isTextureHandle(value)) return [value];
  const known = contents.get(value);
  if (known) return known;
  const prototype = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) return [];
  contents.set(value, []); // a cycle ends here
  const found: TextureHandle[] = [];
  for (const item of Array.isArray(value) ? value : Object.values(value))
    if (item !== null && typeof item === "object") for (const handle of texturesIn(item)) found.push(handle);
  contents.set(value, found);
  return found;
}

/**
 * Whether a port of this type may hold a texture, alone or inside a container.
 * Asked before `texturesIn`, so a graph with a million points is not walked.
 */
export function carriesTextures(type: string): boolean {
  return ["texture", "any", "bundle", "object", "array"].includes(type) || type.includes(".");
}

export function hasTexturePorts(definition: Pick<NodeDefinition, "inputs" | "outputs">): boolean {
  return [...Object.values(definition.inputs ?? {}), ...Object.values(definition.outputs ?? {})]
    .some((port) => port.kind === "data" && port.type === "texture");
}

/**
 * What a bypassed node puts on its `texture` outputs: the input of the same
 * name, otherwise the first texture input that has a value, otherwise nothing.
 */
export function bypassTextures(
  definition: Pick<NodeDefinition, "inputs" | "outputs">,
  inputs: Readonly<Record<string, unknown>>,
): Map<string, TextureHandle | undefined> {
  const usable = Object.entries(definition.inputs ?? {}).flatMap(([name, port]) => {
    const value = inputs[name];
    return port.kind === "data" && port.type === "texture" && isTextureHandle(value) ? [[name, value] as const] : [];
  });
  const result = new Map<string, TextureHandle | undefined>();
  for (const [name, port] of Object.entries(definition.outputs ?? {}))
    if (port.kind === "data" && port.type === "texture")
      result.set(name, (usable.find(([input]) => input === name) ?? usable[0])?.[1]);
  return result;
}

export interface TextureStoreOptions {
  /** Every value the graph can still hand to a reader. */
  readonly roots: () => Iterable<unknown>;
  /** Whether a maker is still in the graph. */
  readonly has: (maker: unknown) => boolean;
  /** The device was lost: these makers' outputs are gone. */
  readonly onLost?: (makers: readonly unknown[]) => void;
}

export interface TextureCook {
  /** The node's GPU capability with `outputTexture` added. */
  readonly gpu: GpuCapability;
  /**
   * The execute has settled. The textures it made stay held until
   * `published()` says the host has committed or discarded its outputs.
   */
  end(published?: () => boolean): void;
}

/**
 * What a graph needs of a texture store. A host passes one as `createRuntime({
 * textures })` when a texture a run returned must outlive that graph; a
 * `TextureStore` is one.
 */
export interface RuntimeTextureStore {
  /**
   * A node starts to cook. `maker` is its id in the run. A store recycles for
   * makers its `has` knows, so a host that keeps nodes of its own maps the id here.
   */
  begin(maker: string, label: string, gpu: GpuCapability, inputs: Readonly<Record<string, unknown>>): TextureCook;
  /** Values that also keep their textures, asked on every collect, until the returned call. */
  addRoots(roots: () => Iterable<unknown>): () => void;
}

export class TextureStore implements RuntimeTextureStore {
  private readonly used = new Set<Slot>();
  private readonly spare: Slot[] = [];
  private readonly cooks = new Set<{ readonly slots: Set<Slot>; done: () => boolean }>();
  /** What each maker's last cook took, by key: the spares worth keeping. */
  private readonly demand = new Map<unknown, Map<string, number>>();
  private readonly watched = new WeakSet<object>();
  private readonly lost = new WeakSet<object>();
  private readonly extraRoots = new Set<() => Iterable<unknown>>();
  private disposed = false;

  constructor(private readonly options: TextureStoreOptions) {}

  addRoots(roots: () => Iterable<unknown>): () => void {
    const entry = () => roots(); // its own identity, so adding one function twice is two entries
    this.extraRoots.add(entry);
    return () => {
      if (this.extraRoots.delete(entry)) this.collect();
    };
  }

  /** Start a cook: its inputs stay as they are until `end`. */
  begin(maker: unknown, label: string, gpu: GpuCapability, inputs: Readonly<Record<string, unknown>>): TextureCook {
    if (this.disposed) throw new Error(`${label}: the graph was closed`);
    const device = gpu.device;
    this.watch(device);
    const cook = { slots: new Set<Slot>(), done: () => false };
    for (const [name, value] of Object.entries(inputs))
      for (const handle of texturesIn(value)) {
        const slot = slots.get(handle)?.slot;
        if (!slot) throw new Error(`${label}: the texture on input "${name}" is gone (freed, or its GPU device was lost); cook its source again`);
        if (slot.device !== device) throw new Error(`${label}: the texture on input "${name}" is on another GPU device`);
        cook.slots.add(slot);
      }
    this.cooks.add(cook);
    const taken = new Map<string, number>();
    const outputTexture = (name: string, spec: TextureSpec): TextureHandle => {
      const slot = this.acquire(maker, `${label} ${name}`, device, spec);
      cook.slots.add(slot);
      taken.set(slot.key, (taken.get(slot.key) ?? 0) + 1);
      return slot.handle;
    };
    return {
      gpu: Object.create(gpu, { outputTexture: { value: outputTexture, enumerable: true } }) as GpuCapability,
      end: (published = () => true) => {
        cook.done = published;
        this.demand.set(maker, taken);
        this.collect();
      },
    };
  }

  /** Recycle what nothing reaches, and free the spares no maker would take. */
  collect(): void {
    const reached = new Set<Slot>();
    for (const cook of this.cooks) {
      if (cook.done()) this.cooks.delete(cook);
      else for (const slot of cook.slots) reached.add(slot);
    }
    if (!this.disposed)
      for (const roots of [() => this.options.roots(), ...this.extraRoots])
        for (const root of roots())
          for (const handle of texturesIn(root)) {
            const slot = slots.get(handle)?.slot;
            if (slot) reached.add(slot);
          }
    for (const slot of this.used)
      if (!slot.holds && !reached.has(slot)) {
        this.used.delete(slot);
        slots.get(slot.handle)!.slot = null;
        this.spare.push(slot);
      }
    const keep = new Map<string, number>();
    for (const [maker, taken] of this.demand) {
      if (!this.options.has(maker)) this.demand.delete(maker);
      else for (const [key, count] of taken) keep.set(key, Math.max(keep.get(key) ?? 0, count));
    }
    for (let index = this.spare.length - 1; index >= 0; index--) {
      const slot = this.spare[index]!;
      const left = this.disposed ? 0 : keep.get(slot.key) ?? 0;
      if (left > 0) keep.set(slot.key, left - 1);
      else {
        this.spare.splice(index, 1);
        slot.texture.destroy();
      }
    }
  }

  /** The graph closed. A cook still running keeps its textures until it ends. */
  dispose(): void {
    this.disposed = true;
    this.demand.clear();
    this.collect();
  }

  private acquire(maker: unknown, label: string, device: Device, spec: TextureSpec): Slot {
    if (this.disposed) throw new Error(`${label}: the graph was closed`);
    if (this.lost.has(device)) throw new Error(`${label}: the GPU device was lost; cook again`);
    const whole = (value: number, name: string): number => {
      if (!Number.isFinite(value)) throw new Error(`${label}: ${name} must be a number, got ${value}`);
      return Math.max(1, Math.round(value));
    };
    const width = whole(spec.width, "width");
    const height = whole(spec.height, "height");
    const layers = whole(spec.layers ?? 1, "layers");
    const mipLevelCount = whole(spec.mipLevelCount ?? 1, "mipLevelCount");
    const format = spec.format ?? "rgba16float";
    const usage = (spec.usage ?? RENDER_ATTACHMENT) | ALWAYS;
    const key = [width, height, layers, mipLevelCount, format, usage].join(":");
    this.collect();
    const index = this.spare.findIndex((slot) => slot.key === key && slot.device === device);
    const texture = index >= 0
      ? this.spare.splice(index, 1)[0]!.texture
      : device.createTexture({ label, size: [width, height, layers], format, usage, mipLevelCount });
    const handle = new GraphTexture(texture, width, height, layers, format) as unknown as TextureHandle;
    const slot: Slot = { texture, key, device, maker, handle, holds: 0 };
    slots.get(handle)!.slot = slot;
    this.used.add(slot);
    return slot;
  }

  private watch(device: Device): void {
    if (this.watched.has(device)) return;
    this.watched.add(device);
    void device.lost?.then(() => this.lose(device)).catch(() => {});
  }

  private lose(device: Device): void {
    this.lost.add(device);
    const makers = new Set<unknown>();
    for (const slot of this.used) {
      if (slot.device !== device) continue;
      this.used.delete(slot);
      slots.get(slot.handle)!.slot = null;
      slot.texture.destroy();
      if (this.options.has(slot.maker)) makers.add(slot.maker);
    }
    for (let index = this.spare.length - 1; index >= 0; index--)
      if (this.spare[index]!.device === device) this.spare.splice(index, 1)[0]!.texture.destroy();
    if (!this.disposed && makers.size) this.options.onLost?.([...makers]);
  }
}
