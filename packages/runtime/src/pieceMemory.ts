/**
 * What a loop over pieces remembers, so that an unchanged piece does not run its
 * body again.
 *
 * The rule: a cook gives the same result as running everything. When unsure, run.
 *
 * A loop has one record: its signature (everything the body can read except the
 * piece itself) and, by index, each piece with its result. While the signature
 * matches, a piece equal to the kept one gives the kept result.
 *
 * This relies on no node changing a value after handing it over. Nothing checks it.
 */
import { CACHE_MODULE } from "./nodeCache.js";
import { loopPieceEnd, LOOP_PIECE_MODULE, nearestBox, nearestLoop, integerProp, readsBundleFields, type LoopLayout } from "./runtimeTopology.js";
import { LOOP_START_MODULE } from "./loopLayout.js";
import type { RuntimeConnection, RuntimeNode } from "./runtimeTypes.js";

/** How much a memory holds before it forgets, in typed array bytes. */
export const PIECE_MEMORY_BYTES = 256 * 2 ** 20;
/** Values nested deeper than this are never the same: it also ends a cycle. */
const MAX_DEPTH = 64;
const PIECE_MODULE = "cascade.geo.Piece";
/**
 * Nodes that declare a capability and are still a function of their inputs.
 * Boolean declares `assets` only to reach the solid kernel; it reads no file.
 */
const PURE_DESPITE_CAPABILITY: ReadonlySet<string> = new Set(["cascade.geo.Boolean"]);

/** Everything a body can read except its piece. Compared once per cook. */
export interface LoopSignature {
  /** Compared by content: seed, wires, and each body node's id, props and inputs. */
  readonly settings: unknown;
  /** Each body node's code, by identity. Its loader, because a few core nodes make a new execute function per load. */
  readonly loaders: readonly unknown[];
  /** Values read from outside the body. */
  readonly outside: readonly unknown[];
}

interface KeptPiece {
  readonly piece: unknown;
  readonly result: unknown;
  readonly buffers: ReadonlySet<ArrayBufferLike>;
}

/** One loop's kept pieces, all made under one signature. */
export class LoopRecord {
  readonly pieces = new Map<number, KeptPiece>();
  /** How many kept pieces use each buffer, so a shared one counts once. */
  readonly buffers = new Map<ArrayBufferLike, number>();
  bytes = 0;
  /** A piece did not fit: no new ones are tried. */
  full = false;
  /** A kept result holds packed copies, whose shapes are matched by identity when pieces merge. */
  holdsShapes = false;
  constructor(readonly loopId: string, readonly signature: LoopSignature) {}
}

export class PieceMemory {
  /** Least recently used first. */
  private readonly loops = new Map<string, LoopRecord>();
  constructor(private readonly limit: number = PIECE_MEMORY_BYTES) {}

  get bytes(): number {
    let total = 0;
    for (const record of this.loops.values()) total += record.bytes;
    return total;
  }

  /**
   * The record for this cook: the kept one if its signature matches, else a new
   * one. A new object, so an older run still going cannot write into it.
   */
  open(loopId: string, signature: LoopSignature | undefined): LoopRecord | undefined {
    const kept = this.loops.get(loopId);
    this.loops.delete(loopId);
    if (!signature) return undefined;
    const record = kept && sameSignature(kept, signature) ? kept : new LoopRecord(loopId, signature);
    this.loops.set(loopId, record);
    return record;
  }

  /** The kept entry at `index` if its piece is the same as `piece`. */
  find(record: LoopRecord, index: number, piece: unknown): { readonly result: unknown } | undefined {
    const kept = record.pieces.get(index);
    return kept && sameValue(kept.piece, piece) ? kept : undefined;
  }

  keep(record: LoopRecord, index: number, piece: unknown, result: unknown): void {
    if (this.loops.get(record.loopId) !== record) return;
    const replaces = forget(record, index);
    if (record.full && !replaces) return;
    const buffers = new Set<ArrayBufferLike>();
    collect(piece, buffers, 0);
    if (collect(result, buffers, 0)) record.holdsShapes = true;
    let added = 0;
    for (const buffer of buffers) if (!record.buffers.has(buffer)) added += buffer.byteLength;
    let total = this.bytes + added;
    if (total > this.limit)
      for (const [id, other] of this.loops) {
        if (other === record) continue;
        this.loops.delete(id);
        total -= other.bytes;
        if (total <= this.limit) break;
      }
    if (total > this.limit) {
      record.full = true;
      return;
    }
    for (const buffer of buffers) record.buffers.set(buffer, (record.buffers.get(buffer) ?? 0) + 1);
    record.bytes += added;
    record.pieces.set(index, { piece, result, buffers });
  }

  /** Forgets pieces past the end, after a cook with fewer. */
  trim(record: LoopRecord, count: number): void {
    for (const index of [...record.pieces.keys()]) if (index >= count) forget(record, index);
  }

  clear(): void {
    this.loops.clear();
  }
}

function forget(record: LoopRecord, index: number): boolean {
  const kept = record.pieces.get(index);
  if (!kept) return false;
  record.pieces.delete(index);
  for (const buffer of kept.buffers) {
    const uses = record.buffers.get(buffer)! - 1;
    if (uses > 0) record.buffers.set(buffer, uses);
    else {
      record.buffers.delete(buffer);
      record.bytes -= buffer.byteLength;
    }
  }
  return true;
}

/** Adds the buffers under `value`; true if it holds packed copies. */
function collect(value: unknown, buffers: Set<ArrayBufferLike>, depth: number): boolean {
  if (typeof value !== "object" || value === null || depth > MAX_DEPTH) return false;
  if (ArrayBuffer.isView(value)) {
    buffers.add(value.buffer);
    return false;
  }
  let shapes = isPacked(value);
  if (Array.isArray(value)) {
    for (const item of value) if (typeof item === "object" && collect(item, buffers, depth + 1)) shapes = true;
  } else {
    for (const key in value) {
      const item = (value as Record<string, unknown>)[key];
      if (typeof item === "object" && collect(item, buffers, depth + 1)) shapes = true;
    }
  }
  return shapes;
}

/** `PackedCopies`: merging gives one shape object one number, so its shapes are compared by identity. */
function isPacked(value: object): boolean {
  return "shapes" in value && "transforms" in value;
}

function sameSignature(record: LoopRecord, next: LoopSignature): boolean {
  const kept = record.signature;
  return (
    sameItems(kept.loaders, next.loaders) &&
    sameValue(kept.settings, next.settings) &&
    kept.outside.length === next.outside.length &&
    kept.outside.every((value, index) => {
      const other = next.outside[index];
      if (value === other) return true;
      // An equal copy of a packed shape would merge as a second shape.
      return !(record.holdsShapes && holdsGeometry(other, 0)) && sameValue(value, other);
    })
  );
}

function sameItems(first: readonly unknown[], second: readonly unknown[]): boolean {
  return first.length === second.length && first.every((item, index) => item === second[index]);
}

function holdsGeometry(value: unknown, depth: number): boolean {
  if (typeof value !== "object" || value === null || ArrayBuffer.isView(value)) return false;
  if (depth > MAX_DEPTH || (value as { kind?: unknown }).kind === "geometry") return true;
  return Object.values(value).some((item) => holdsGeometry(item, depth + 1));
}

/**
 * The same content, bit for bit: -0 is not 0, key order counts, and an instance
 * of a class this does not know is the same only as itself.
 */
export function sameValue(first: unknown, second: unknown, depth = 0): boolean {
  if (Object.is(first, second)) return true;
  if (typeof first !== "object" || typeof second !== "object" || first === null || second === null) return false;
  if (depth > MAX_DEPTH) return false;
  const prototype: unknown = Object.getPrototypeOf(first);
  if (prototype !== Object.getPrototypeOf(second)) return false;
  if (ArrayBuffer.isView(first)) return !(first instanceof DataView) && sameBits(first, second as ArrayBufferView);
  if (prototype === Array.prototype) {
    const a = first as readonly unknown[];
    const b = second as readonly unknown[];
    if (a.length !== b.length) return false;
    for (let index = 0; index < a.length; index += 1) if (!sameValue(a[index], b[index], depth + 1)) return false;
    return true;
  }
  if (prototype !== Object.prototype && prototype !== null) return false;
  if (Object.getOwnPropertySymbols(first).length || Object.getOwnPropertySymbols(second).length) return false;
  const keys = Object.keys(first);
  const others = Object.keys(second);
  if (keys.length !== others.length) return false;
  for (let index = 0; index < keys.length; index += 1) if (keys[index] !== others[index]) return false;
  const a = first as Record<string, unknown>;
  const b = second as Record<string, unknown>;
  const packed = isPacked(first);
  for (const key of keys) {
    if (packed && key === "shapes") {
      if (!Array.isArray(a.shapes) || !Array.isArray(b.shapes) || !sameItems(a.shapes, b.shapes)) return false;
    } else if (!sameValue(a[key], b[key], depth + 1)) return false;
  }
  return true;
}

/** Both views have the same class. Compared four bytes at a time where they line up. */
function sameBits(first: ArrayBufferView, second: ArrayBufferView): boolean {
  const size = first.byteLength;
  if (size !== second.byteLength) return false;
  const words = (first.byteOffset | second.byteOffset | size) % 4 === 0;
  const a = words ? new Uint32Array(first.buffer, first.byteOffset, size / 4) : new Uint8Array(first.buffer, first.byteOffset, size);
  const b = words ? new Uint32Array(second.buffer, second.byteOffset, size / 4) : new Uint8Array(second.buffer, second.byteOffset, size);
  for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return false;
  return true;
}

/** Whether a node's outputs depend on nothing but what a signature holds. */
function reusable(node: RuntimeNode): boolean {
  const { definition, moduleId } = node;
  return (
    moduleId.startsWith("cascade.") &&
    moduleId !== CACHE_MODULE &&
    node.execute !== undefined &&
    definition.runsOn === "portable" &&
    (!definition.capabilities?.length || PURE_DESPITE_CAPABILITY.has(moduleId)) &&
    !definition.source &&
    !definition.keys?.length &&
    !definition.requires?.length &&
    !definition.ioBound &&
    ![definition.inputs, definition.outputs].some((ports) =>
      Object.values(ports ?? {}).some((port) => port.kind === "trigger" || port.type === "texture")) &&
    !readsBundleFields(node)
  );
}

/** What `loopSignature` reads from the graph that is cooking. */
export interface SignatureGraph {
  readonly loops: LoopLayout;
  readonly connections: readonly RuntimeConnection[];
  /** The seed and whatever else is the same for every node. */
  readonly common: readonly unknown[];
  readonly output: (nodeId: string, name: string) => unknown;
  readonly input: (nodeId: string, name: string) => unknown;
}

/**
 * The signature of `owner`'s body, or nothing when the body must always run: a
 * node in it is not a pure function, or the loop is inside another one (an
 * unchanged outer piece skips it whole).
 *
 * `body` is every node inside, nested loops' too. The index is not in it:
 * pieces are kept by index. The count is, when the body can read it.
 */
export function loopSignature(
  owner: RuntimeNode,
  body: readonly RuntimeNode[],
  result: { readonly nodeId: string; readonly outputName: string } | undefined,
  count: number,
  graph: SignatureGraph,
): LoopSignature | undefined {
  if (nearestLoop(owner, graph.loops) || !body.every(reusable)) return undefined;
  const inside = new Map(body.map((node) => [node.id, node]));
  if (!result || !inside.has(result.nodeId)) return undefined;
  const wires = graph.connections.filter((wire) => inside.has(wire.target.nodeId));

  /** Reads this loop's piece from the pass, not from its wire. */
  const readsPiece = (id: string): boolean => {
    const node = inside.get(id);
    if (node?.moduleId === PIECE_MODULE) return nearestBox(node, graph.loops, "foreach") === owner;
    if (node?.moduleId !== LOOP_PIECE_MODULE) return false;
    const loop = wires.find((wire) => wire.target.nodeId === id && wire.target.inputName === "loop");
    return loopPieceEnd(node, loop?.source.nodeId, graph.loops) === owner;
  };
  // This block's Loop is given the whole geometry, which its pieces already stand for, unless a body node reads it.
  const ignored = new Set(
    body
      .filter((node) => node.moduleId === LOOP_START_MODULE && graph.loops.ends.get(node.id) === owner.id &&
        !wires.some((wire) => wire.source.nodeId === node.id && !readsPiece(wire.target.nodeId)))
      .map((node) => node.id),
  );

  const outside: unknown[] = [];
  for (const wire of wires)
    if (!inside.has(wire.source.nodeId) && !ignored.has(wire.target.nodeId))
      outside.push(graph.output(wire.source.nodeId, wire.source.outputName));
  for (const node of body)
    if (node.moduleId === "cascade.core.Input" && node.parent && !inside.has(node.parent))
      outside.push(graph.input(node.parent, `input_${integerProp(node.props.inputIndex)}`));

  const readsCount = wires.some((wire) => wire.source.outputName === "count" && readsPiece(wire.source.nodeId)) ||
    (result.outputName === "count" && readsPiece(result.nodeId));
  return {
    settings: [
      graph.common,
      readsCount ? count : null,
      [result.nodeId, result.outputName],
      body.map((node) => [node.id, node.moduleId, node.parent, node.bypassed, { ...node.props }, ignored.has(node.id) ? null : { ...node.inputs }]),
      wires.map(({ source, target, order, variadicIndex }) => [source.nodeId, source.outputName, target.nodeId, target.inputName, order, variadicIndex]),
    ],
    loaders: body.map((node) => node.registration.loadExecute),
    outside,
  };
}
