import { attributeArray, isStringAttribute, type AnyAttribute, type AttributeStorage } from "@cascade/contracts";

/** The elements each new element blends: `a` at u = 0 to `b` at u = 1. */
export interface Sources {
  readonly a: Int32Array;
  readonly b: Int32Array;
  readonly u: Float64Array;
}

export const sources = (count: number): Sources => ({ a: new Int32Array(count), b: new Int32Array(count), u: new Float64Array(count) });

export const nearer = ({ a, b, u }: Sources, index: number): number => (u[index]! < 0.5 ? a[index]! : b[index]!);

const INTEGER_STORAGE = new Set<AttributeStorage>(["i32", "u8"]);

export function interpolate(attribute: AnyAttribute, from: Sources): AnyAttribute {
  const count = from.u.length;
  if (isStringAttribute(attribute))
    return { ...attribute, data: Int32Array.from(from.u, (_, index) => attribute.data[nearer(from, index)]!) };
  const { size, storage } = attribute;
  const data = attributeArray(storage, size * count);
  const rounds = INTEGER_STORAGE.has(storage);
  for (let index = 0; index < count; index += 1) {
    const u = from.u[index]!;
    for (let component = 0; component < size; component += 1) {
      const start = attribute.data[from.a[index]! * size + component]!;
      const end = attribute.data[from.b[index]! * size + component]!;
      // The ends exactly: a corner must not move by a rounding error.
      const value = u === 0 ? start : u === 1 ? end : start + (end - start) * u;
      data[index * size + component] = rounds ? Math.round(value) : value;
    }
  }
  return { storage, size, data };
}
