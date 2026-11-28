/**
 * `cascade run --json` `data.outputs`: what each node produced, as plain JSON,
 * so an agent reads a Measure, a Diff, an analyst's report or a scalar from the
 * run's own answer instead of opening `<graph>.cache/<node>/<key>/value.json`.
 *
 * Shape: `{ [nodeId]: { [port]: value } }`, only nodes that produced something.
 * Scalars, strings, arrays and objects (report bundles) come through whole.
 * What would swamp the answer is replaced by a reference that says what it was:
 * pixel and geometry buffers become `{ "$bytes": n }` / `{ "$array": "Float32Array", length }`,
 * an image is its file path (the asset object's `path`), and a value too large to
 * print becomes `{ "$truncated": true, bytes }`. Nothing here throws on an odd
 * value: an output that cannot be shown is named, not fatal.
 */
import type { LoadedCascadeGraph } from '../../packages/runtime/src/types.js';

/** Characters of a string, and entries of an array, kept whole. */
export const MAX_STRING = 20_000;
export const MAX_ARRAY = 1_000;
/** One port's JSON, in bytes, before it is replaced by a truncation marker. */
export const MAX_PORT_BYTES = 64 * 1024;
const MAX_DEPTH = 8;

export type OutputValues = Record<string, Record<string, unknown>>;

function describe(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null) return null;
  switch (typeof value) {
    case 'undefined': case 'function': case 'symbol': return undefined;
    case 'number': return Number.isFinite(value) ? value : String(value);
    case 'bigint': return String(value);
    case 'boolean': return value;
    case 'string':
      return value.length > MAX_STRING
        ? { $truncated: true, length: value.length, head: value.slice(0, 200) }
        : value;
    default:
  }
  const object = value as object;
  if (object instanceof ArrayBuffer || ArrayBuffer.isView(object)) {
    const view = object as ArrayBufferView;
    if (object instanceof Uint8Array || object instanceof Uint8ClampedArray || object instanceof ArrayBuffer) {
      return { $bytes: view.byteLength };
    }
    return { $array: object.constructor.name, length: (view as unknown as { length?: number }).length ?? view.byteLength };
  }
  if (seen.has(object)) return '[circular]';
  if (depth >= MAX_DEPTH) return '[nested too deep]';
  seen.add(object);
  try {
    if (object instanceof Map) return describe(Object.fromEntries(object), depth, seen);
    if (object instanceof Set) return describe([...object], depth, seen);
    if (Array.isArray(object)) {
      const items = object.length > MAX_ARRAY ? object.slice(0, 20) : object;
      const shown = items.map((item) => describe(item, depth + 1, seen) ?? null);
      return object.length > MAX_ARRAY ? { $truncated: true, length: object.length, head: shown } : shown;
    }
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(object)) {
      const shown = describe(item, depth + 1, seen);
      if (shown !== undefined) result[key] = shown;
    }
    return result;
  } finally {
    seen.delete(object);
  }
}

/** One value as JSON-safe data, with buffers and oversized values replaced by references. */
export function describeOutput(value: unknown): unknown {
  const shown = describe(value, 0, new WeakSet());
  if (shown === undefined) return undefined;
  let bytes: number;
  try { bytes = JSON.stringify(shown).length; } catch { return { $truncated: true, reason: 'not serialisable' }; }
  return bytes > MAX_PORT_BYTES ? { $truncated: true, bytes } : shown;
}

/** Every node's output values after a completed run, or only `nodes` when given. */
export function collectOutputs(graph: Pick<LoadedCascadeGraph, 'inspect' | 'getOutputs'>, nodes?: readonly string[]): OutputValues {
  const wanted = nodes?.length ? new Set(nodes) : undefined;
  const result: OutputValues = {};
  for (const node of graph.inspect().nodes) {
    if (wanted && !wanted.has(node.id)) continue;
    const ports: Record<string, unknown> = {};
    for (const [port, value] of graph.getOutputs(node.id)) {
      const shown = describeOutput(value);
      if (shown !== undefined) ports[port] = shown;
    }
    if (Object.keys(ports).length) result[node.id] = ports;
  }
  return result;
}
