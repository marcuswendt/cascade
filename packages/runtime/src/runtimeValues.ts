/**
 * Runtime values: the checks, deep-freezing and copies every node output and
 * input goes through, plus the error helpers. Split out of runtime.ts (27 Nov
 * 2026), no behaviour change.
 */
import {
  bundleFieldType,
  bundleValueProblem,
  isBundleValue,
  isCamera,
  isLight,
  isScene,
  TYPE_COMPONENTS,
  type BundleFieldDefinitions,
} from "@cascade/contracts";
import { CascadeRuntimeError } from "./error.js";
import { isTextureHandle } from "./textures.js";
import type { RuntimeValuePolicy } from "./types.js";

export function runtimeError(code: string, message: string): CascadeRuntimeError {
  return new CascadeRuntimeError(code, [{ phase: "runtime", code, message }]);
}
export function misuse(code: string, message: string): never {
  throw runtimeError(code, message);
}
export function snapshot<T>(value: T): T {
  const clone = cloneValue(value, new WeakSet()) as T;
  if (clone !== null && typeof clone === "object") settled.add(clone);
  return clone;
}

/**
 * Plain arrays and objects already checked and deep-frozen — by `cloneValue`
 * or `settle` — so a second snapshot of the same value is a lookup, not a
 * copy. A runtime value is read far more often than it is made: the producer
 * sets it once, then the event, `getOutputs`, `finish` and `inspect` each
 * used to clone it again (a 1M-point array four times a frame).
 *
 * Only roots and containers of objects are recorded; a leaf of primitives
 * (a `[x, y]` point) is cheaper to re-walk than to record a million times.
 */
const settled = new WeakSet<object>();

/** Plain containers copied by `cloneValue`, for the copy-count tests. */
let copiedContainers = 0;
/** How many plain arrays/objects the runtime has copied in this process. */
export function runtimeValueCopies(): number {
  return copiedContainers;
}

function isPlainContainer(value: object): boolean {
  if (Array.isArray(value)) return true;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function checkScalar(value: unknown): void {
  if (typeof value === "number" && !Number.isFinite(value))
    misuse("runtime/non-serializable-value", "Runtime numbers must be finite");
  if (
    typeof value === "function" ||
    typeof value === "symbol" ||
    typeof value === "bigint"
  )
    misuse(
      "runtime/non-serializable-value",
      `Runtime values cannot contain ${typeof value}`,
    );
}

/**
 * Check a value a node handed over and deep-freeze it where it stands: the
 * same rules as `cloneValue` (finite numbers, no functions, no cycles, class
 * instances and typed arrays passed through untouched), without allocating.
 * The producer gave it away with `set()`; freezing is what keeps the
 * consumers' view of it from changing under them.
 */
export function settle<T>(value: T): T {
  if (value === null || typeof value !== "object") {
    checkScalar(value);
    return value;
  }
  if (!settled.has(value) && isPlainContainer(value)) {
    settleContainer(value, new WeakSet());
    settled.add(value);
  }
  return value;
}

/** Returns whether `value` held any plain container (and so was recorded). */
function settleContainer(value: object, ancestors: WeakSet<object>): boolean {
  let nested = false;
  const visit = (item: unknown) => {
    if (item === null || typeof item !== "object") {
      checkScalar(item);
      return;
    }
    if (settled.has(item) || !isPlainContainer(item)) return;
    if (ancestors.has(item))
      misuse(
        "runtime/non-serializable-value",
        "Runtime values cannot contain cycles",
      );
    if (!nested) {
      nested = true;
      ancestors.add(value);
    }
    if (settleContainer(item, ancestors)) settled.add(item);
  };
  if (Array.isArray(value)) for (let index = 0; index < value.length; index++) visit(value[index]);
  else for (const key of Object.keys(value)) visit((value as Record<string, unknown>)[key]);
  if (nested) ancestors.delete(value);
  Object.freeze(value);
  return nested;
}

/**
 * `"trust"`: the top level is checked by `runtimeValue`'s type test and
 * frozen shallowly, so `push` or `sort` on a handed-over array still throws;
 * nested contents are not walked.
 */
export function trust<T>(value: T): T {
  if (value === null || typeof value !== "object") {
    checkScalar(value);
    return value;
  }
  if (isPlainContainer(value)) Object.freeze(value);
  return value;
}

export function immutableMap<K, V>(entries: Iterable<readonly [K, V]>): ReadonlyMap<K, V> {
  const source = new Map(entries);
  let view: ReadonlyMap<K, V>;
  view = Object.freeze({
    get size() { return source.size; },
    has(key: K) { return source.has(key); },
    get(key: K) { return source.get(key); },
    entries() { return source.entries(); },
    keys() { return source.keys(); },
    values() { return source.values(); },
    [Symbol.iterator]() { return source[Symbol.iterator](); },
    forEach(callback: (value: V, key: K, map: ReadonlyMap<K, V>) => void, thisArg?: unknown) {
      source.forEach((value, key) => callback.call(thisArg, value, key, view));
    },
  });
  return view;
}
function cloneValue(value: unknown, ancestors: WeakSet<object>): unknown {
  checkScalar(value);
  if (value === undefined || value === null || typeof value !== "object")
    return value;
  if (settled.has(value) || !isPlainContainer(value)) return value;
  if (ancestors.has(value))
    misuse(
      "runtime/non-serializable-value",
      "Runtime values cannot contain cycles",
    );
  ancestors.add(value);
  copiedContainers++;
  const clone = Array.isArray(value)
    ? value.map((item) => cloneValue(item, ancestors))
    : Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          key,
          cloneValue(item, ancestors),
        ]),
      );
  ancestors.delete(value);
  return Object.freeze(clone);
}

/**
 * An output value, checked against its declaration. A bundle with declared
 * fields may only set those, and each one must be a valid value of its type.
 */
export function outputValue(
  value: unknown,
  definition: { readonly type: string; readonly fields?: unknown },
  path: string,
  policy: RuntimeValuePolicy,
): unknown {
  // Handed over by the producer, so adopted (frozen where it stands), not copied.
  const adopt = policy === "trust" ? trust : settle;
  if (definition.type !== "bundle" || !definition.fields)
    return runtimeValue(value, definition.type, false, path, adopt);
  const fields = definition.fields as BundleFieldDefinitions;
  const problem = bundleValueProblem(value, fields);
  if (problem) misuse("runtime/value-type", `${path} ${problem}`);
  if (isBundleValue(value))
    for (const [field, item] of Object.entries(value))
      runtimeValue(item, bundleFieldType(fields[field]), true, `${path}.${field}`, (checked) => checked);
  return runtimeValue(value, "bundle", false, path, adopt);
}


/** A value for a data input, saved or set: its own type, or one it also accepts. */
export function inputValue(
  value: unknown,
  definition: { readonly type: string; readonly default?: unknown; readonly alsoAccepts?: readonly string[] },
  path: string,
): unknown {
  const also = definition.alsoAccepts?.find((type) =>
    type === "float" ? typeof value === "number" : Array.isArray(value) && value.length === TYPE_COMPONENTS[type]);
  return runtimeValue(value, also ?? definition.type, !("default" in definition), path);
}

const orNull = (shape: (value: unknown) => boolean) => (value: unknown) => value === null || shape(value);
const isGeometryShape = (value: unknown) => ["geometry", "geometry-file"].includes((value as { kind: string }).kind);
/** What a value of each type looks like at its top level; contents are never walked. */
const SHAPES: Readonly<Record<string, (value: unknown) => boolean>> = {
  float: Number.isFinite,
  int: Number.isInteger,
  bool: (value) => typeof value === "boolean",
  string: (value) => typeof value === "string",
  bundle: isBundleValue,
  texture: isTextureHandle,
  array: orNull((value) => Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView))),
  object: (value) => typeof value === "object",
  geometry: orNull(isGeometryShape),
  camera: orNull(isCamera),
  light: orNull(isLight),
  scene: orNull((value) => isScene(value) || isGeometryShape(value)),
};

/** Whether `value` has the top-level shape of `type`. A type with no shape here is never refused. */
export function hasShape(value: unknown, type: string): boolean {
  const length = TYPE_COMPONENTS[type];
  if (length === undefined) return SHAPES[type]?.(value) ?? true;
  return Array.isArray(value) && value.length === length && value.every(type.endsWith("i") ? Number.isInteger : Number.isFinite);
}

export function runtimeValue(
  value: unknown,
  type: string,
  allowUndefined: boolean,
  path: string,
  /** How a checked value is kept: copied (a caller's value) by default. */
  keep: (value: unknown) => unknown = snapshot,
): unknown {
  if (value === undefined) {
    if (allowUndefined) return undefined;
    misuse("runtime/value-type", `${path} requires a ${type} value`);
  }
  if (!hasShape(value, type)) misuse("runtime/value-type", `${path} is not a valid ${type}: expected ${type}, got ${describeReceived(value)}${type === "texture" ? "; make it with outputTexture, or pass an input texture on unchanged" : ""}`);
  return keep(value);
}

/**
 * The value a typed port received, in a few words, for the error that refuses
 * it: `null`, `number NaN`, `string "abc"`, `array of 3`, `object {a, b}`.
 * An agent reading "expected bool, got null" knows the producer returned
 * nothing; "is not a valid bool" says only that something went wrong.
 */
function describeReceived(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return `array of ${value.length}`;
  if (ArrayBuffer.isView(value)) return `${value.constructor.name} of ${value.byteLength} bytes`;
  switch (typeof value) {
    case "string": return `string ${JSON.stringify(value.length > 40 ? `${value.slice(0, 40)}...` : value)}`;
    case "number": return `number ${value}`;
    case "boolean": return `boolean ${value}`;
    case "object": {
      const keys = Object.keys(value as object);
      return `object {${keys.slice(0, 4).join(", ")}${keys.length > 4 ? ", ..." : ""}}`;
    }
    default: return typeof value;
  }
}

export function sameValues(a: readonly unknown[], b: readonly unknown[], equal: (x: unknown, y: unknown) => boolean): boolean {
  return a.length === b.length && a.every((value, index) => equal(value, b[index]));
}

export function sameJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; }
}
