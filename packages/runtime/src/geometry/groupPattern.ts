import { isStringAttribute, levelCount, POSITION_ATTRIBUTE, type AttributeLevel, type Geometry } from "@cascade/contracts";

import { geometryError, hasAttribute, readString } from "./attributes.js";
import { positionReader } from "./faces.js";
import { groupMask, groupNames, type GroupLevel } from "./groups.js";
import { volumeCentre, volumeReader } from "./volumes.js";

/**
 * Houdini's group patterns, read left to right: group names with `*` and `?`,
 * element numbers and ranges (`4`, `0-9`, `0-100:2`), `*` for everything, and
 * attribute comparisons (`@name=leaf*`, `@P.y>0`, `@id=1,4-6`). A term adds to
 * the selection; `!` in front adds what it does not match, `^` takes its
 * matches out and `&` keeps only them.
 */

type Test = (element: number) => boolean;
type Comparison = "=" | "!=" | ">" | "<" | ">=" | "<=";

const TERM = /(?:[^\s"]|"[^"]*")+/g;
const COMPARISON = /^@(\w+)(?:\.([xyzwuvrgba])|\[(\d+)\])?(==|!=|>=|<=|=|>|<)(.+)$/;
const NUMBERS = /^(\d+)(?:-(\d+)(?::([1-9]\d*))?)?$/;
const NAME = /^[\w*?]+$/;
const COMPONENTS: Record<string, number> = { x: 0, y: 1, z: 2, w: 3, u: 0, v: 1, r: 0, g: 1, b: 2, a: 3 };
const OTHER = { point: "primitive", primitive: "point" } as const;

function terms(pattern: string): { operator: string; body: string }[] {
  if ((pattern.split('"').length - 1) % 2)
    geometryError("group-pattern", `${pattern} has an unclosed quote`);
  return (pattern.match(TERM) ?? []).map((term) => {
    const operator = /^[!^&]/.test(term) ? term[0]! : "";
    return { operator, body: term.slice(operator.length) };
  });
}

const isName = (body: string) => body !== "*" && NAME.test(body) && !NUMBERS.test(body);

/** A component letter as an index: `w` is the third of u, v, w and the fourth of x, y, z, w. */
export function componentIndex(letter: string, size: number): number {
  return letter === "w" && size === 3 ? 2 : COMPONENTS[letter]!;
}

/** Whole-string match, where `*` is any run and `?` any one character. */
function wildcard(pattern: string): (text: string) => boolean {
  const source = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*+/g, ".*").replace(/\?/g, ".");
  const expression = new RegExp(`^${source}$`, "su");
  return (text) => expression.test(text);
}

/**
 * The attributes a list of names means, in the order the geometry holds them:
 * `*` and `?` match, `^` takes out. A wildcard never means `P`, which would
 * move the model; name it outright.
 */
export function matchAttributeNames(geometry: Geometry, level: AttributeLevel, pattern: string): string[] {
  const names = Object.keys(geometry[level]);
  const chosen = new Set<string>();
  for (const term of pattern.split(/\s+/).filter(Boolean)) {
    const body = term.replace(/^\^/, "");
    const literal = !/[*?]/.test(body);
    const hits = names.filter(wildcard(body)).filter((name) => literal || level !== "point" || name !== POSITION_ATTRIBUTE);
    if (body !== term) for (const name of hits) chosen.delete(name);
    else if (hits.length === 0 && literal && geometry.pointCount > 0) {
      const elsewhere = (["point", "vertex", "primitive", "detail"] as const).filter((other) => Object.keys(geometry[other]).includes(body));
      geometryError("missing-attribute", `there is no ${level} attribute ${body}${elsewhere.length ? `; it is on ${elsewhere.join(" and ")}` : ""}. ${level} attributes: ${names.join(", ") || "none"}`);
    } else for (const name of hits) chosen.add(name);
  }
  return names.filter((name) => chosen.has(name));
}

/** The elements a pattern selects, as a new mask. An empty pattern selects none. */
export function matchGroupPattern(geometry: Geometry, level: GroupLevel, pattern: string): Uint8Array {
  const count = levelCount(geometry, level);
  const mask = new Uint8Array(count);
  // Nothing to select from, and an unconnected input has no names to check.
  if (geometry.pointCount === 0 && !geometry.volumes) return mask;
  for (const { operator, body } of terms(pattern)) {
    const test = termTest(geometry, level, body);
    for (let element = 0; element < count; element += 1) {
      const hit = test(element);
      if (operator === "^") mask[element] &= hit ? 0 : 1;
      else if (operator === "&") mask[element] &= hit ? 1 : 0;
      else if (hit !== (operator === "!")) mask[element] = 1;
    }
  }
  return mask;
}

/**
 * The level a pattern speaks of, from the groups it names; with no group named,
 * points when there is nothing else. Refuses when both levels fit.
 */
export function guessGroupLevel(geometry: Geometry, pattern: string): GroupLevel {
  if (geometry.primitiveCount === 0) return "point";
  const names = terms(pattern).map(({ body }) => body).filter(isName);
  const found = (["primitive", "point"] as const).filter((level) =>
    names.some((name) => groupNames(geometry, level).some(wildcard(name))));
  if (found.length === 1) return found[0]!;
  if (found.length === 0 && names.length > 0) return "primitive";
  return geometryError(
    "group-type",
    found.length ? `${pattern} names both a point and a primitive group; set the group type` : `${pattern} names no group; set the group type`,
  );
}

function termTest(geometry: Geometry, level: GroupLevel, body: string): Test {
  if (body === "*") return () => true;
  const numbers = NUMBERS.exec(body);
  if (numbers) {
    const first = Number(numbers[1]);
    const last = Number(numbers[2] ?? first);
    const step = Number(numbers[3] ?? 1);
    return (element) => element >= first && element <= last && (element - first) % step === 0;
  }
  const comparison = COMPARISON.exec(body);
  if (comparison) return attributeTest(geometry, level, comparison);
  if (!isName(body)) geometryError("group-pattern", `cannot read ${body || "a lone operator"}`);

  const names = groupNames(geometry, level).filter(wildcard(body));
  if (names.length === 0 && !/[*?]/.test(body)) {
    const elsewhere = groupMask(geometry, OTHER[level], body) ? `; ${body} is a ${OTHER[level]} group` : "";
    geometryError("group-missing", `there is no ${level} group ${body}${elsewhere}. ${level} groups: ${groupNames(geometry, level).join(", ") || "none"}`);
  }
  const masks = names.map((name) => groupMask(geometry, level, name)!);
  return (element) => masks.some((mask) => mask[element] === 1);
}

function attributeTest(geometry: Geometry, level: GroupLevel, parts: RegExpExecArray): Test {
  const [body, name, letter, index, written, raw] = parts as unknown as string[];
  const operator = (written === "==" ? "=" : written) as Comparison;
  const values = raw!.replace(/"/g, "").split(",");
  const attribute = hasAttribute(geometry, level, name!) ? geometry[level][name!] : undefined;

  if (attribute && isStringAttribute(attribute)) {
    if (operator !== "=" && operator !== "!=")
      geometryError("group-pattern", `${body}: ${name} is text, which compares with = or != only`);
    const tests = values.map(wildcard);
    const matches = (text: string) => tests.some((test) => test(text));
    const slots = attribute.table.map(matches);
    const blank = matches("");
    return (element) => {
      const slot = attribute.data[element]!;
      return ((slot < 0 ? blank : slots[slot] ?? matches(readString(attribute, element))) === (operator === "="));
    };
  }

  let read: (element: number) => number;
  // A 32-bit float never equals the decimal typed for it, so round that too.
  let round = (value: number) => value;
  if (attribute) {
    const { data, size, storage } = attribute;
    const component = letter ? componentIndex(letter, size) : Number(index ?? 0);
    if (component >= size)
      geometryError("group-pattern", `${body}: ${level}.${name} has ${size} component${size === 1 ? "" : "s"}`);
    read = (element) => data[element * size + component]!;
    if (storage === "f32") round = Math.fround;
  } else if (name === "elemnum" || name === (level === "point" ? "ptnum" : "primnum")) {
    read = (element) => element;
  } else if (name === "P") {
    const component = letter ? COMPONENTS[letter]! : Number(index ?? 0);
    if (component > 2) geometryError("group-pattern", `${body}: P has 3 components`);
    read = primitiveCentre(geometry, component);
  } else {
    const at = (["point", "vertex", "primitive"] as const).filter((other) => hasAttribute(geometry, other, name!));
    return geometryError("group-attribute", `${body}: there is no ${level} attribute ${name}${at.length ? `; it is on ${at.join(" and ")}` : ""}`);
  }

  const number = (text: string): number => {
    const value = text.trim() === "" ? NaN : Number(text);
    if (!Number.isFinite(value)) geometryError("group-pattern", `${body}: ${text || "nothing"} is not a number`);
    return round(value);
  };
  if (operator === "=" || operator === "!=") {
    const ranges = values.map((value) => {
      const range = /^(-?[\d.]+)-(-?[\d.]+)$/.exec(value);
      return range ? [number(range[1]!), number(range[2]!)] as const : [number(value), number(value)] as const;
    });
    return (element) => {
      const value = read(element);
      return ranges.some(([from, to]) => value >= from && value <= to) === (operator === "=");
    };
  }
  const limit = number(raw!.replace(/"/g, ""));
  if (operator === ">") return (element) => read(element) > limit;
  if (operator === "<") return (element) => read(element) < limit;
  if (operator === ">=") return (element) => read(element) >= limit;
  return (element) => read(element) <= limit;
}

/** `P` of a primitive: the mean of its points, or the middle of a volume, on one axis. */
export function primitiveCentre(geometry: Geometry, axis: number): (primitive: number) => number {
  const position = positionReader(geometry);
  const { vertexPoints, offsets } = geometry.topology;
  const volumeOf = volumeReader(geometry);
  return (primitive) => {
    const volume = volumeOf(primitive);
    if (volume) return volumeCentre(volume, axis);
    const start = offsets[primitive]!;
    const end = offsets[primitive + 1]!;
    let total = 0;
    for (let vertex = start; vertex < end; vertex += 1) total += position(vertexPoints[vertex]!, axis);
    return total / (end - start);
  };
}
