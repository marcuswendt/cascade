/**
 * Values between threads, for `postMessage`.
 *
 * A structured clone keeps typed arrays, `-0`, key order, and which objects are
 * shared inside one message. It loses what is frozen, objects without a
 * prototype, and any link to an earlier message. So a message holds the values
 * nearly as they are, with short lists that put those back.
 *
 * Merging gives one shape object one number, so a shape must stay one object
 * across messages and there and back. Each side therefore numbers every
 * geometry it sends, and large volumes to save the copy; from then on both
 * sides send the number.
 *
 * Nothing is transferred: the sender may still hold what it sends. As in
 * `pieceMemory.ts`, this relies on no value changing after it is handed over.
 */
import { CascadeRuntimeError } from "./error.js";
import { collectBuffers, isPacked, PIECE_MEMORY_BYTES } from "./pieceMemory.js";
import { isTextureHandle } from "./textures.js";

/** A value and the port it is on, which a refusal names. */
export interface CrossingValue {
  readonly nodeId: string;
  readonly port: string;
  readonly value: unknown;
  /**
   * This geometry is sent once and no other message will hold it, so it gets no
   * number: a loop's pieces and results. Its shapes and volumes still do.
   */
  readonly once?: boolean;
}

/** Plain data for `postMessage`. Messages must arrive in the order they were packed, each once. */
export interface CrossingMessage {
  readonly values: readonly unknown[];
  /** The frozen objects in `values`, or "all". */
  readonly frozen: "all" | readonly object[];
  /** Objects without a prototype. */
  readonly bare: readonly object[];
  /** Values sent with a number for the first time. */
  readonly numbered: readonly (readonly [id: number, value: object])[];
  /** Where a value the receiver has belongs: in this object, under this key. A negative number is one the receiver gave out. */
  readonly known: readonly (readonly [holder: object, key: string | number, id: number])[];
  /** The sender's numbers that go once this message is read. */
  readonly forget: readonly number[];
  /** The receiver's numbers that the sender has forgotten, as asked. */
  readonly forgotten: readonly number[];
}

/** A smaller volume is sent again rather than remembered. */
const VOLUME_BYTES = 16 * 1024;
/** What an entry counts for on top of its arrays, so small ones are bounded too. */
const ENTRY_BYTES = 512;

interface Entry {
  readonly id: number;
  readonly bytes: number;
  /** The last run that used it. */
  run: number;
}

/** One side of a channel. Each thread has one per other thread. */
export class Crossing {
  /** What this side numbered, least recently used first. A geometry always comes before its shapes, so it goes first. */
  private readonly mine = new Map<object, Entry>();
  /** By number, also those going, until the other side says it forgot them: a message with one may be on its way. */
  private readonly given = new Map<number, object>();
  /** What the other side numbered. It decides when they go. */
  private readonly theirs = new Map<number, object>();
  private readonly theirIds = new Map<object, number>();
  private forget: number[] = [];
  private forgotten: number[] = [];
  private lastId = 0;
  private run = 0;
  private held = 0;

  constructor(private readonly limit: number = PIECE_MEMORY_BYTES) {}

  /** Bytes in the values this side has numbered. */
  get bytes(): number {
    return this.held;
  }

  /**
   * Call between runs. The table is kept to its limit by dropping the least
   * recently used, but a geometry used in the current run stays until the run
   * ends, even over the limit: sent again it would arrive as a second shape. So
   * each run must pack every value it uses, also those sent before.
   */
  nextRun(): void {
    this.run += 1;
    this.trim();
  }

  /** Makes a message. A value that cannot cross throws, and then nothing here has changed. */
  pack(items: readonly CrossingValue[]): CrossingMessage {
    const packing = new Packing(this.mine, this.theirIds);
    const values = packing.values(items);
    const numbered: [number, object][] = [];
    for (const [value, copy] of packing.fresh()) {
      const bytes = bytesOf(value);
      const geometry = isGeometry(value);
      if (!geometry && (bytes < VOLUME_BYTES || bytes > this.limit)) continue;
      const id = (this.lastId += 1);
      this.mine.set(value, { id, bytes, run: this.run });
      this.given.set(id, value);
      this.held += bytes;
      numbered.push([id, copy]);
    }
    for (const value of packing.used) this.use(value);
    this.trim();
    const { forget, forgotten } = this;
    this.forget = [];
    this.forgotten = [];
    return { values, frozen: packing.allFrozen ? "all" : packing.frozen, bare: packing.bare, numbered, known: packing.known, forget, forgotten };
  }

  /** The values of a message that has arrived. It takes the message over. */
  unpack(message: CrossingMessage): readonly unknown[] {
    for (const [id, value] of message.numbered) {
      this.theirs.set(id, value);
      this.theirIds.set(value, id);
    }
    for (const value of message.bare) Object.setPrototypeOf(value, null);
    const known = new Set<object>();
    for (const [holder, key, id] of message.known) {
      const value = id < 0 ? this.given.get(-id) : this.theirs.get(id);
      if (!value) throw new Error(`Value ${id} is not known on this thread: a message was lost or read out of order.`);
      this.use(value);
      known.add(value);
      (holder as Record<string | number, unknown>)[key] = value;
    }
    if (message.frozen === "all") for (const value of message.values) freeze(value, known);
    else for (const value of message.frozen) Object.freeze(value);
    for (const id of message.forgotten) this.given.delete(id);
    if (message.forget.length) this.drop(message.forget);
    return message.values;
  }

  /** Marks a value as used in this run, and its shapes after it: either side may have numbered them. */
  private use(value: object): void {
    const entry = this.mine.get(value);
    if (entry) {
      entry.run = this.run;
      this.mine.delete(value);
      this.mine.set(value, entry);
    }
    for (const shape of shapesOf(value)) this.use(shape);
  }

  private trim(): void {
    if (this.held <= this.limit) return;
    for (const [value, entry] of this.mine) {
      if (entry.run === this.run && isGeometry(value)) continue;
      this.retire(value, entry);
      if (this.held <= this.limit) return;
    }
  }

  private retire(value: object, entry: Entry): void {
    this.mine.delete(value);
    this.held -= entry.bytes;
    this.forget.push(entry.id);
  }

  /** The other side's numbers go, and with a shape every geometry here that holds it. */
  private drop(ids: readonly number[]): void {
    const gone = new Set<object>();
    for (const id of ids) {
      const value = this.theirs.get(id);
      this.theirs.delete(id);
      if (value) {
        this.theirIds.delete(value);
        gone.add(value);
      }
      this.forgotten.push(id);
    }
    for (const [value, entry] of this.mine)
      if (shapesOf(value).some((shape) => gone.has(shape))) this.retire(value, entry);
  }
}

/** Stands in for a value the receiver has. */
const KNOWN = Symbol("known");
type Holder = Record<string | number, unknown>;

/** The walk over one message's values. It changes nothing but itself, so a refusal leaves no trace. */
class Packing {
  readonly frozen: object[] = [];
  readonly bare: object[] = [];
  readonly known: [object, string | number, number][] = [];
  /** Geometries and volumes in this message, numbered before or not. */
  readonly used = new Set<object>();
  allFrozen = true;
  /** Each object with objects in it, with what is sent for it; nothing while it is being walked. */
  private readonly sent = new Map<object, object | undefined>();
  private readonly unnumbered = new Set<object>();
  private readonly path: (string | number)[] = [];
  private from!: CrossingValue;

  constructor(private readonly mine: ReadonlyMap<object, Entry>, private readonly theirs: ReadonlyMap<object, number>) {}

  values(items: readonly CrossingValue[]): unknown[] {
    const values: unknown[] = [];
    for (const item of items) {
      this.from = item;
      const sent = this.walk(item.value, item.once);
      if (sent === KNOWN) this.known.push([values, values.length, this.idOf(item.value as object)!]);
      values.push(sent === KNOWN ? null : sent);
    }
    return values;
  }

  /** What has no number yet and may get one, with what is sent for it. */
  *fresh(): Iterable<readonly [object, object]> {
    for (const value of this.unnumbered) yield [value, this.sent.get(value)!];
  }

  private idOf(value: object): number | undefined {
    const theirs = this.theirs.get(value);
    return theirs === undefined ? this.mine.get(value)?.id : -theirs;
  }

  private walk(value: unknown, once = false): unknown {
    if (typeof value !== "object" || value === null) {
      if (typeof value === "function" || typeof value === "symbol") this.refuse(`a ${typeof value}`);
      return value;
    }
    if (this.idOf(value) !== undefined) {
      this.used.add(value);
      return KNOWN;
    }
    const geometry = isGeometry(value);
    if (geometry && !once) this.number(value);
    if (this.sent.has(value)) return this.sent.get(value) ?? this.refuse("an object that holds itself");
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return this.memory(value);

    const list = Array.isArray(value);
    const prototype: unknown = Object.getPrototypeOf(value);
    if (list ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null)
      this.refuse(isTextureHandle(value) ? "a GPU texture" : `a ${(value as object).constructor?.name || "class instance"}`);
    if (!list && Object.getOwnPropertySymbols(value).length) this.refuse("an object with a symbol as a key");

    if (geometry) for (const volume of (value as { volumes?: readonly object[] }).volumes ?? []) this.number(volume);
    const copy = this.contents(value as Holder, list);
    if (prototype === null) this.bare.push(copy);
    if (Object.isFrozen(value)) this.frozen.push(copy);
    else this.allFrozen = false;
    return copy;
  }

  /** The object itself, or a copy of it with gaps where the receiver puts values it has. */
  private contents(value: Holder, list: boolean): object {
    let copy: Holder | undefined;
    let nested = false;
    const visit = (key: string | number): void => {
      const item = value[key];
      if (typeof item === "object" && item !== null) {
        if (!nested) this.sent.set(value, undefined);
        nested = true;
      } else if (typeof item !== "function" && typeof item !== "symbol") return;
      this.path.push(key);
      const sent = this.walk(item);
      this.path.pop();
      if (sent === item) return;
      copy ??= (list ? (value as unknown as unknown[]).slice() : { ...value }) as Holder;
      copy[key] = sent === KNOWN ? null : sent;
      if (sent === KNOWN) this.known.push([copy, key, this.idOf(item as object)!]);
    };
    if (list) for (let index = 0; index < (value.length as number); index += 1) visit(index);
    else for (const key of Object.keys(value)) visit(key);
    const sent = copy ?? value;
    // An object with nothing nested is sent as itself, so there is no need to remember it.
    if (nested || isGeometry(value) || this.unnumbered.has(value)) this.sent.set(value, sent);
    return sent;
  }

  private number(value: object): void {
    if (this.idOf(value) !== undefined) return;
    this.unnumbered.add(value);
    this.used.add(value);
  }

  private memory(value: ArrayBufferView | ArrayBuffer): object {
    if (ArrayBuffer.isView(value)) {
      const prototype = Object.getPrototypeOf(value) as object;
      if (prototype !== DataView.prototype && Object.getPrototypeOf(prototype) !== TYPED_ARRAY) this.refuse(`a ${value.constructor.name}`);
    }
    const buffer = ArrayBuffer.isView(value) ? value.buffer : value;
    // Posting shared memory shares it: the other thread could then change it.
    if (!(buffer instanceof ArrayBuffer)) this.refuse("shared memory");
    if ((buffer as { detached?: boolean }).detached) this.refuse("an array whose memory was given away");
    return value;
  }

  private refuse(what: string): never {
    const { nodeId, port } = this.from;
    const at = this.path.length ? ` at ${this.path.join(".")}` : "";
    const code = "runtime/value-cannot-cross";
    const message = `${nodeId}.${port} cannot go to another thread: it holds ${what}${at}.`;
    throw new CascadeRuntimeError(code, [{ phase: "runtime", code, message, path: nodeId }]);
  }
}

const TYPED_ARRAY = Object.getPrototypeOf(Uint8Array.prototype) as object;

function isGeometry(value: object): boolean {
  return (value as { kind?: unknown }).kind === "geometry";
}

function shapesOf(value: object): readonly object[] {
  const packed = (value as { packed?: object }).packed;
  return packed && isPacked(packed) ? (packed as { shapes: readonly object[] }).shapes : [];
}

function bytesOf(value: object): number {
  const buffers = new Set<ArrayBufferLike>();
  collectBuffers(value, buffers, 0);
  let bytes = ENTRY_BYTES;
  for (const buffer of buffers) bytes += buffer.byteLength;
  return bytes;
}

/** Freezes an arrived value, but not what this thread already had. */
function freeze(value: unknown, known: ReadonlySet<object>): void {
  if (typeof value !== "object" || value === null || ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return;
  if (known.has(value) || Object.isFrozen(value)) return;
  Object.freeze(value);
  if (Array.isArray(value)) for (let index = 0; index < value.length; index += 1) freeze(value[index], known);
  else for (const key of Object.keys(value)) freeze((value as Holder)[key], known);
}
