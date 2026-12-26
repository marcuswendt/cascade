import { isStringAttribute, levelCount, type AttributeLevel, type Geometry } from "@cascade/contracts";

import { clamp, fit, fit01, lerp, MATH_SCOPE, noise, random, smooth } from "../expressions/math.js";
import { hasTimeReference, mapCode } from "../expressions/preprocess.js";
import { attributeAt, type ElementSource } from "./attributeFill.js";
import { geometryError, readAttribute } from "./attributes.js";
import { componentIndex, primitiveCentre } from "./groupPattern.js";

/**
 * An expression evaluated once per element: a parameter expression that also
 * reads attributes, as `@pscale`, `@P.y` and `@name`, plus `@elemnum`,
 * `@ptnum`, `@primnum`, `@numelem`, `@numpt`, `@numprim` and `@numvtx`. A
 * vertex also reads its point's and its primitive's attributes, every element
 * reads detail, and a primitive's `P` is its centre.
 */

const REFERENCE = /@([A-Za-z_]\w*)(?:\.([xyzwuvrgba])\b)?/g;
const FUNCTIONS = { ...MATH_SCOPE, fit, fit01, clamp, lerp, smooth, noise, random };

export function elementExpression(
  geometry: Geometry,
  level: AttributeLevel,
  source: string,
  constants: Readonly<Record<string, unknown>> = {},
): ElementSource {
  const slots = new Map<string, string>();
  const readers: ElementSource[] = [];
  const code = mapCode(source, (part) => part.replace(REFERENCE, (written: string, name: string, letter?: string) => {
    let slot = slots.get(written);
    if (slot === undefined) {
      slot = `_a${readers.length}`;
      slots.set(written, slot);
      readers.push(elementReader(geometry, level, name, letter));
    }
    return slot;
  }));
  const fail = (error: unknown, where = ""): never =>
    geometryError("expression", `${source || "an empty expression"}${where}: ${error instanceof Error ? error.message : String(error)}`);
  if (hasTimeReference(mapCode(code, (part) => part, () => '""')))
    fail("time is not read per element; put it on Value and use value here");

  const scope = { ...FUNCTIONS, ...constants };
  let evaluate: (...values: unknown[]) => unknown;
  try {
    evaluate = new Function(...Object.keys(scope), `"use strict"; return (${[...slots.values()].join(", ")}) => (\n${code}\n);`)(...Object.values(scope));
  } catch (error) {
    return fail(error);
  }
  return (element) => {
    try {
      return evaluate(...readers.map((read) => read(element)));
    } catch (error) {
      return fail(error, ` at element ${element}`);
    }
  };
}

function elementReader(geometry: Geometry, level: AttributeLevel, name: string, letter?: string): ElementSource {
  const { vertexPoints, offsets } = geometry.topology;
  const own: ElementSource = (element) => element;
  const pointOf = (vertex: number) => vertexPoints[vertex]!;
  let owners: Int32Array | undefined;
  const primitiveOf = (vertex: number) => {
    if (!owners) {
      owners = new Int32Array(geometry.vertexCount);
      for (let primitive = 0; primitive < geometry.primitiveCount; primitive += 1)
        owners.fill(primitive, offsets[primitive]!, offsets[primitive + 1]!);
    }
    return owners[vertex]!;
  };
  const places: [AttributeLevel, (element: number) => number][] = [[level, own as (element: number) => number]];
  if (level === "vertex") places.push(["point", pointOf], ["primitive", primitiveOf]);
  if (level !== "detail") places.push(["detail", () => 0]);

  for (const [place, index] of places) {
    const attribute = attributeAt(geometry, place, name);
    if (!attribute) continue;
    if (letter === undefined) return (element) => readAttribute(attribute, index(element));
    if (isStringAttribute(attribute)) return geometryError("expression", `@${name}.${letter}: ${name} is text`);
    const { data, size } = attribute;
    const component = componentIndex(letter, size);
    if (component >= size)
      geometryError("expression", `@${name}.${letter}: ${place}.${name} has ${size} component${size === 1 ? "" : "s"}`);
    return (element) => data[index(element) * size + component]!;
  }

  if (level === "primitive" && name === "P") {
    const axes = [0, 1, 2].map((axis) => primitiveCentre(geometry, axis));
    if (letter === undefined) return (primitive) => axes.map((axis) => axis(primitive as number));
    return axes[componentIndex(letter, 3)] ?? geometryError("expression", `@P.${letter}: P has 3 components`);
  }
  if (name === "elemnum") return own;
  if (name === "ptnum" && level === "point") return own;
  if (name === "ptnum" && level === "vertex") return pointOf;
  if (name === "primnum" && level === "primitive") return own;
  if (name === "primnum" && level === "vertex") return primitiveOf;
  const counts: Record<string, number> = {
    numelem: levelCount(geometry, level),
    numpt: geometry.pointCount,
    numprim: geometry.primitiveCount,
    numvtx: geometry.vertexCount,
  };
  if (name in counts) return () => counts[name];
  // An unconnected input has no attributes to check.
  if (geometry.pointCount === 0 && !geometry.volumes) return () => 0;
  const elsewhere = (["point", "vertex", "primitive"] as const).filter((other) => attributeAt(geometry, other, name));
  return geometryError(
    "missing-attribute",
    `@${name}: there is no ${level} attribute ${name}${elsewhere.length ? `; it is on ${elsewhere.join(" and ")}, promote it first` : ""}`,
  );
}
