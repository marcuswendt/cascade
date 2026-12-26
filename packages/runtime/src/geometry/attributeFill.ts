import {
  attributeArrayFrom,
  isStringAttribute,
  levelCount,
  type AnyAttribute,
  type AttributeLevel,
  type Geometry,
  type Vec3,
} from "@cascade/contracts";

import { valueNoise } from "../pop/forces.js";
import {
  checkAttributeName,
  createStringAttribute,
  geometryError,
  hasAttribute,
  readString,
  setAttribute,
  setDetail,
  attributeDefault,
} from "./attributes.js";
import { positionReader } from "./faces.js";
import { matchGroupPattern, primitiveCentre } from "./groupPattern.js";
import { detailAsAttribute } from "./promote.js";

export type AttributeOperation = "set" | "add" | "multiply";

export interface AttributeFillOptions {
  readonly level: AttributeLevel;
  readonly name: string;
  readonly type: "float" | "integer" | "string";
  /** Numbers per element; text always has one value. */
  readonly size?: number;
  /** A group pattern; the elements outside it keep what they had. */
  readonly group?: string;
  /** How the value joins the one already there. */
  readonly operation?: AttributeOperation;
}

/** The value of one element: one number fills every component. */
export type ElementSource = (element: number) => unknown;

/** The elements a group pattern selects; a vertex is in when its primitive is. */
function elementMask(geometry: Geometry, level: AttributeLevel, pattern: string): Uint8Array {
  if (level === "detail") return geometryError("group-level", "detail has one value and no groups; clear the group");
  if (level !== "vertex") return matchGroupPattern(geometry, level, pattern);
  const primitives = matchGroupPattern(geometry, "primitive", pattern);
  const { offsets } = geometry.topology;
  const mask = new Uint8Array(geometry.vertexCount);
  primitives.forEach((member, primitive) => mask.fill(member, offsets[primitive]!, offsets[primitive + 1]!));
  return mask;
}

/** Create or change one attribute from a value per element. */
export function fillAttribute(geometry: Geometry, options: AttributeFillOptions, source: ElementSource): Geometry {
  const { level, name, type, group = "", operation = "set" } = options;
  const size = type === "string" ? 1 : (options.size ?? 1);
  const path = `${level}.${name}`;
  checkAttributeName(name);
  const count = levelCount(geometry, level);
  const mask = group.trim() === "" ? undefined : elementMask(geometry, level, group);
  const existing = attributeAt(geometry, level, name);

  if (operation !== "set") {
    if (type === "string") geometryError("attribute-operation", `${path} is text, which can only be set`);
    // An unconnected input has nothing to add to, and still cooks.
    if (!existing && (geometry.pointCount > 0 || geometry.volumes))
      geometryError("missing-attribute", `there is no ${path} to ${operation === "add" ? "add to" : "multiply"}; use Set`);
  }
  if (existing && (mask || operation !== "set") && (isStringAttribute(existing) !== (type === "string") || existing.size !== size))
    geometryError(
      "attribute-size",
      `${path} holds ${isStringAttribute(existing) ? "text" : `${existing.size} number${existing.size === 1 ? "" : "s"}`} per element; set the same type to change part of it`,
    );

  if (type === "string") {
    const before = existing && isStringAttribute(existing) ? existing : undefined;
    const values = Array.from({ length: count }, (_, element) => {
      if (mask && !mask[element]) return before ? readString(before, element) : "";
      const value = source(element);
      if (typeof value !== "string" && typeof value !== "number")
        geometryError("attribute-value", `${path}: element ${element} gives ${String(value)}, not text`);
      return String(value);
    });
    return level === "detail" ? setDetail(geometry, name, values[0]!) : setAttribute(geometry, level, name, createStringAttribute(values));
  }

  const before = existing && !isStringAttribute(existing) && existing.size === size ? existing : undefined;
  const data = new Float64Array(count * size);
  for (let element = 0; element < count; element += 1) {
    const inside = !mask || mask[element] === 1;
    const value = inside ? source(element) : undefined;
    if (Array.isArray(value) && value.length !== size)
      geometryError("attribute-value", `${path}: element ${element} gives ${value.length} numbers for a size of ${size}`);
    for (let component = 0; component < size; component += 1) {
      const index = element * size + component;
      const old = before ? before.data[index]! : attributeDefault(name);
      if (!inside) {
        data[index] = old;
        continue;
      }
      const raw: unknown = Array.isArray(value) ? value[component] : value;
      const number = typeof raw === "boolean" ? Number(raw) : raw;
      if (typeof number !== "number" || !Number.isFinite(number))
        return geometryError("attribute-value", `${path}: element ${element} gives ${typeof raw === "string" ? `the text "${raw}"` : String(raw)}, not a finite number`);
      const result = operation === "add" ? old + number : operation === "multiply" ? old * number : number;
      data[index] = type === "integer" ? Math.trunc(result) : result;
    }
  }
  if (level === "detail") return setDetail(geometry, name, size === 1 ? data[0]! : Array.from(data));
  // Whole numbers written to part of a float attribute leave the rest its fractions.
  const float = before?.storage === "f32" || before?.storage === "f64";
  const storage = type === "integer" && !(mask && float) ? "i32" : before?.storage === "f32" ? "f32" : "f64";
  return setAttribute(geometry, level, name, { storage, size, data: attributeArrayFrom(storage, data) });
}

/** The attribute at any level; a detail value reads as an attribute of one element. */
export function attributeAt(geometry: Geometry, level: AttributeLevel, name: string): AnyAttribute | undefined {
  if (level !== "detail") return hasAttribute(geometry, level, name) ? geometry[level][name] : undefined;
  return Object.prototype.hasOwnProperty.call(geometry.detail, name)
    ? detailAsAttribute(geometry.detail[name]!, 1)
    : undefined;
}

export interface NoiseOptions {
  /** Size of the largest features on each axis. */
  readonly elementSize: Vec3;
  readonly offset?: Vec3;
  /** The noise runs from 0 to this, or from minus this to this when centred. */
  readonly amplitude?: number;
  readonly centered?: boolean;
  /** Layers of noise, each half the size of the last. */
  readonly octaves?: number;
  /** Strength of each layer against the last. */
  readonly roughness?: number;
  readonly seed?: number;
}

/**
 * Noise by position: a point's own, a vertex's point, a primitive's centre, and
 * the origin for detail. Each component gets its own pattern.
 */
export function noiseSource(geometry: Geometry, level: AttributeLevel, size: number, options: NoiseOptions): ElementSource {
  const { elementSize, offset = [0, 0, 0], amplitude = 1, centered = false, octaves = 1, roughness = 0.5, seed = 0 } = options;
  if (!elementSize.every((side) => Number.isFinite(side) && side !== 0))
    geometryError("noise-size", "the element size must not be zero on any axis");
  const position = elementPosition(geometry, level);
  const layers = Math.max(1, Math.min(16, Math.round(octaves)));
  return (element) => {
    const [x, y, z] = elementSize.map((side, axis) => (position(element, axis) + offset[axis]!) / side) as [number, number, number];
    return Array.from({ length: size }, (_, component) => {
      let total = 0;
      let strength = 1;
      let sum = 0;
      for (let layer = 0; layer < layers; layer += 1) {
        const scale = 2 ** layer;
        total += strength * valueNoise(seed + component * 101 + layer * 17, x * scale, y * scale, z * scale);
        sum += strength;
        strength *= roughness;
      }
      const unit = total / sum;
      return amplitude * (centered ? unit * 2 - 1 : unit);
    });
  };
}

function elementPosition(geometry: Geometry, level: AttributeLevel): (element: number, axis: number) => number {
  if (level === "detail") return () => 0;
  if (level === "primitive") {
    const axes = [0, 1, 2].map((axis) => primitiveCentre(geometry, axis));
    return (primitive, axis) => axes[axis]!(primitive) || 0;
  }
  const position = positionReader(geometry);
  if (level === "point") return position;
  const { vertexPoints } = geometry.topology;
  return (vertex, axis) => position(vertexPoints[vertex]!, axis);
}
