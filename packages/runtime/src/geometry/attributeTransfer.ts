import { attributeArray, isStringAttribute, levelCount, type AnyAttribute, type Geometry } from "@cascade/contracts";

import { attributeDefault, createStringAttribute, geometryError, hasAttribute, readString, withAttributeSet } from "./attributes.js";
import { positionReader } from "./faces.js";
import { matchAttributeNames, matchGroupPattern, primitiveCentre } from "./groupPattern.js";
import { groupIndices, type GroupLevel } from "./groups.js";
import { nearestSearch } from "./nearest.js";

export interface AttributeTransferOptions {
  readonly level: GroupLevel;
  /** Attribute names, `*` and `?` allowed; `P` only when named outright. */
  readonly attributes: string;
  /** Group patterns limiting what receives and what gives; empty is all. */
  readonly group?: string;
  readonly sourceGroup?: string;
  /** Elements further than this from the source keep what they had. */
  readonly distance?: number;
  /** Past `distance`, fade back to what was there over this width. */
  readonly blendWidth?: number;
  /** How many nearest elements to average, nearer ones counting more. */
  readonly samples?: number;
}

/**
 * Copy attributes from the nearest elements of another geometry, by Houdini's
 * Attribute Transfer. Points are matched by position and primitives by centre.
 * Text and whole numbers are never averaged: they come from the nearest one.
 */
export function transferAttributes(target: Geometry, source: Geometry, options: AttributeTransferOptions): Geometry {
  const { level, distance, group = "", sourceGroup = "" } = options;
  const blendWidth = Math.max(0, options.blendWidth ?? 0);
  if (distance !== undefined && !(distance >= 0)) geometryError("transfer-distance", "the distance must be zero or more");
  const samples = Math.max(1, Math.round(options.samples ?? 1));
  const names = matchAttributeNames(source, level, options.attributes);
  const givers = sourceGroup.trim() === ""
    ? Array.from({ length: levelCount(source, level) }, (_, element) => element)
    : groupIndices(matchGroupPattern(source, level, sourceGroup));
  const count = levelCount(target, level);
  if (names.length === 0 || givers.length === 0 || count === 0) return target;
  const mask = group.trim() === "" ? undefined : matchGroupPattern(target, level, group);

  const search = nearestSearch(centres(source, level), givers);
  const places = centres(target, level);
  const width = Math.min(samples, givers.length);
  const nearest = new Int32Array(count * width).fill(-1);
  const weights = new Float64Array(count * width);
  /** How much of the source each element takes, 0 to 1. */
  const mix = new Float64Array(count);
  const limit = distance === undefined ? Infinity : distance + blendWidth;
  for (let element = 0; element < count; element += 1) {
    if (mask && !mask[element]) continue;
    const found = search(places[element * 3]!, places[element * 3 + 1]!, places[element * 3 + 2]!, width, limit);
    if (found.length === 0) continue;
    const first = found[0]!.distance;
    // Squaring in the search can let a distance through a rounding error past
    // the limit, which without a blend width still counts as reached.
    mix[element] = distance === undefined || first <= distance || blendWidth === 0 ? 1 : Math.max(0, 1 - (first - distance) / blendWidth);
    // Inverse square distance; relative to the nearest, so it cannot overflow.
    let total = 0;
    const share = found.map((hit, rank) => {
      const weight = rank === 0 ? 1 : first === 0 ? 0 : (first / hit.distance) ** 2;
      total += weight;
      return weight;
    });
    found.forEach((hit, rank) => {
      nearest[element * width + rank] = hit.element;
      weights[element * width + rank] = share[rank]! / total;
    });
  }

  const set: Record<string, AnyAttribute> = { ...target[level] };
  const partial = mix.some((amount) => amount < 1);
  for (const name of names) {
    const from = source[level][name]!;
    const existing = hasAttribute(target, level, name) ? target[level][name] : undefined;
    if (existing && partial && (isStringAttribute(existing) !== isStringAttribute(from) || existing.size !== from.size))
      geometryError("attribute-size", `${level}.${name} differs in type or size between the two geometries, so only part of it cannot be replaced`);
    if (isStringAttribute(from)) {
      const before = existing && isStringAttribute(existing) ? existing : undefined;
      set[name] = createStringAttribute(Array.from({ length: count }, (_, element) =>
        mix[element]! >= 0.5 ? readString(from, nearest[element * width]!) : before ? readString(before, element) : ""));
      continue;
    }
    const before = existing && !isStringAttribute(existing) && existing.size === from.size ? existing : undefined;
    const { size } = from;
    const whole = from.storage === "i32" || from.storage === "u8";
    // Two storages meeting in one attribute take the one that holds both.
    const storage = before && partial && before.storage !== from.storage ? "f64" : from.storage;
    const data = attributeArray(storage, count * size);
    for (let element = 0; element < count; element += 1) {
      const amount = whole ? Math.round(mix[element]!) : mix[element]!;
      for (let component = 0; component < size; component += 1) {
        const index = element * size + component;
        const old = before ? before.data[index]! : attributeDefault(name);
        if (amount === 0) {
          data[index] = old;
          continue;
        }
        let value = 0;
        if (whole) value = from.data[nearest[element * width]! * size + component]!;
        else
          for (let rank = element * width; rank < (element + 1) * width; rank += 1)
            if (nearest[rank]! >= 0) value += weights[rank]! * from.data[nearest[rank]! * size + component]!;
        data[index] = amount === 1 ? value : old + (value - old) * amount;
      }
    }
    set[name] = { storage, size, data };
  }
  return withAttributeSet(target, level, set);
}

/** x, y, z per point, or per primitive centre. A primitive without points sits at the origin. */
function centres(geometry: Geometry, level: GroupLevel): Float64Array {
  const count = levelCount(geometry, level);
  const result = new Float64Array(count * 3);
  const position = positionReader(geometry);
  for (let axis = 0; axis < 3; axis += 1) {
    const read = level === "point" ? (point: number) => position(point, axis) : primitiveCentre(geometry, axis);
    for (let element = 0; element < count; element += 1) result[element * 3 + axis] = read(element) || 0;
  }
  return result;
}
