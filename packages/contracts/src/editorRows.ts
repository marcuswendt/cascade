import type { SelectOption } from "./definition.js";
import type { JsonValue } from "./values.js";

/**
 * What a published parameter's row may declare beyond its control: when it is
 * shown (`visibleWhen`), how its options are grouped, and which parameter it
 * inherits from while it is blank. Types, evaluation and checks live together
 * so the panel, the exported page and the validator agree on one reading.
 */

/**
 * One test of another published parameter, or of how many items an
 * `editor.lists` list holds (`param` is then its id). Every key given must hold.
 * `gt`, `gte`, `lt` and `lte` compare numbers and fail on anything else.
 */
export type VisibleCondition = Readonly<{
  param: string;
  equals?: JsonValue;
  ne?: JsonValue;
  in?: readonly JsonValue[];
  not?: readonly JsonValue[];
  gt?: number;
  gte?: number;
  lt?: number;
  lte?: number;
}>;

/** Holds when at least one entry does; an entry that is a list must hold in full. */
export type VisibleAny = Readonly<{ any: readonly VisibleRule[] }>;

export type VisibleWhen = VisibleCondition | VisibleAny;

/** One condition or any-of group, or a list of them that must all hold. */
export type VisibleRule = VisibleWhen | readonly VisibleWhen[];

/** An option as a parameter publishes it: options sharing a `group` are drawn under that heading. */
export type PublishedOption<T extends "string" | "float"> =
  | SelectOption<T>
  | (Extract<SelectOption<T>, Readonly<{ label: string }>> & Readonly<{ group?: string }>);

/**
 * Blank means "as that parameter". The row shows the inherited value dimmed
 * until someone edits it, and reverting writes `blank` back. The node gives
 * the blank its meaning; the editor only draws it.
 */
export type InheritDeclaration = string | Readonly<{
  /** Published id of the parameter whose value applies while this one is blank. */
  param: string;
  /** The value that means unset. Null, or empty text, when not given; those two always count as blank. */
  blank?: JsonValue;
}>;

export interface Inheritance {
  readonly param: string;
  readonly blank: JsonValue;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const asList = (rule: unknown): readonly unknown[] => (rule === undefined || rule === null ? [] : Array.isArray(rule) ? rule : [rule]);
const same = (a: unknown, b: unknown): boolean => Object.is(a, b)
  || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => same(item, b[index])));

const COMPARE: Record<string, (a: number, b: number) => boolean> = {
  gt: (a, b) => a > b, gte: (a, b) => a >= b, lt: (a, b) => a < b, lte: (a, b) => a <= b,
};
const CONDITION_KEYS = new Set(["param", "equals", "ne", "in", "not", ...Object.keys(COMPARE)]);

/**
 * Whether a `visibleWhen` holds at these values (by published id). No rule
 * always holds. Studio draws graphs nobody validated, so a malformed entry
 * tests nothing and leaves the row in view; it never throws.
 */
export function ruleHolds(rule: VisibleRule | undefined, values: Readonly<Record<string, unknown>>): boolean {
  return asList(rule).every((entry) => {
    if (!isObject(entry)) return true;
    if ("any" in entry) return !Array.isArray(entry.any) || entry.any.some((item) => ruleHolds(item as VisibleRule, values));
    const when = entry as VisibleCondition;
    const value = values[when.param];
    if (Array.isArray(when.in) && !when.in.some((item) => same(item, value))) return false;
    if (Array.isArray(when.not) && when.not.some((item) => same(item, value))) return false;
    if ("equals" in when && !same(when.equals, value)) return false;
    if ("ne" in when && same(when.ne, value)) return false;
    return Object.entries(COMPARE).every(([name, holds]) => {
      const bound = when[name as "gt"];
      return bound === undefined || (typeof value === "number" && holds(value, bound));
    });
  });
}

/** Every condition in a rule, any-of groups flattened. */
export function ruleConditions(rule: VisibleRule | undefined): VisibleCondition[] {
  return asList(rule).flatMap((entry) => (isObject(entry) && Array.isArray(entry.any)
    ? entry.any.flatMap((item) => ruleConditions(item as VisibleRule))
    : [entry as VisibleCondition]));
}

/** What is wrong with a `visibleWhen`, each as the end of a sentence. */
export function ruleProblems(rule: unknown): string[] {
  return asList(rule).flatMap((entry) => {
    if (!isObject(entry)) return [`takes conditions, got ${JSON.stringify(entry)}`];
    if ("any" in entry) {
      if (Object.keys(entry).length > 1) return ["has an any group with other keys beside it; put them in a list"];
      if (!Array.isArray(entry.any) || !entry.any.length) return ["has an any group that is not a list of conditions"];
      return entry.any.flatMap((item) => (asList(item).length ? ruleProblems(item) : ["has an empty entry in an any group"]));
    }
    if (typeof entry.param !== "string" || !entry.param) return ["has a condition without a param"];
    const out: string[] = [];
    for (const key of Object.keys(entry)) if (!CONDITION_KEYS.has(key)) out.push(`has an unknown key ${key}`);
    for (const key of ["in", "not"]) if (entry[key] !== undefined && !Array.isArray(entry[key])) out.push(`needs a list for ${key}`);
    for (const key of Object.keys(COMPARE))
      if (entry[key] !== undefined && !(typeof entry[key] === "number" && Number.isFinite(entry[key]))) out.push(`needs a number for ${key}`);
    return out;
  });
}

/** Checks the `visibleWhen` of something listed beside the rows (an object, a fixed entry), which reads published ids and list ids. */
export function entryRuleIssues(name: string, rule: unknown, known: ReadonlySet<unknown>): { severity: "error" | "warning"; message: string }[] {
  const problems = ruleProblems(rule);
  if (problems.length) return problems.map((problem) => ({ severity: "error", message: `${name} visibleWhen ${problem}` }));
  return ruleConditions(rule as VisibleRule | undefined).filter(({ param }) => !known.has(param))
    .map(({ param }) => ({ severity: "warning", message: `${name} is shown when unknown parameter ${param} matches` }));
}

/** `inherits` in its long form, or null when the parameter declares none. */
export function inheritanceOf(parameter: Readonly<{ inherits?: InheritDeclaration }>): Inheritance | null {
  const inherits = parameter.inherits;
  if (!inherits) return null;
  return typeof inherits === "string" ? { param: inherits, blank: null } : { param: inherits.param, blank: inherits.blank ?? null };
}

export function isBlank(inheritance: Inheritance, value: unknown): boolean {
  return value === undefined || value === null || value === "" || same(value, inheritance.blank);
}

/** Whether a control edits one number. */
export const isNumberControl = (control: unknown): boolean => control === "number" || control === "slider" || control === "int";

/** A number as its prop stores it: text stays text, for a prop that is a number or blank (`""`). */
export const numberAs = (stored: unknown, value: unknown): unknown => (typeof stored === "string" && typeof value === "number" ? String(value) : value);

/** Controls whose props refuse null and empty text when they cook. */
const NO_NULL = new Set(["number", "slider", "int", "seed", "bool", "vec2", "color"]);

type Row = Readonly<{ id: string; control?: string; min?: number; max?: number; group?: string; subgroup?: string; inherits?: InheritDeclaration; visibleWhen?: VisibleRule; disabledWhen?: VisibleRule; options?: readonly unknown[] }>;

/**
 * Values with every blank replaced by what it inherits, following a chain of
 * blanks, and a number held as text read as its number. What the rows show and
 * what `visibleWhen` reads.
 */
export function effectiveValues(parameters: readonly Row[], values: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const byId = new Map(parameters.map((parameter) => [parameter.id, parameter]));
  const resolve = (id: string, seen: readonly string[]): unknown => {
    const parameter = byId.get(id), inheritance = parameter && inheritanceOf(parameter);
    if (!inheritance || seen.includes(id) || !isBlank(inheritance, values[id])) {
      const value = values[id];
      return typeof value === "string" && value.trim() !== "" && isNumberControl(parameter?.control) && Number.isFinite(Number(value)) ? Number(value) : value;
    }
    return resolve(inheritance.param, [...seen, id]);
  };
  const ids = new Set([...Object.keys(values), ...byId.keys()]);
  return Object.fromEntries([...ids].map((id) => [id, resolve(id, [])]));
}

/** Checks `visibleWhen`, `disabledWhen`, `subgroup`, `inherits` and option groups. Codes are `editor/<code>`. */
export function validateRows(parameters: readonly Row[], listIds: readonly unknown[] = []): { severity: "error" | "warning"; code: string; message: string }[] {
  const out: { severity: "error" | "warning"; code: string; message: string }[] = [];
  const byId = new Map(parameters.map((parameter) => [parameter.id, parameter]));
  for (const parameter of parameters) {
    const error = (code: string, message: string) => out.push({ severity: "error", code: `editor/${code}`, message: `Parameter ${parameter.id} ${message}` });
    // `disabledWhen` takes the same shapes as `visibleWhen`: one checker for both.
    for (const [key, code, verb] of [["visibleWhen", "visible-when", "shown"], ["disabledWhen", "disabled-when", "greyed out"]] as const) {
      const problems = ruleProblems(parameter[key]);
      for (const problem of problems) error(code, `${key} ${problem}`);
      if (!problems.length) for (const { param } of ruleConditions(parameter[key]))
        if (!byId.has(param) && !listIds.includes(param)) out.push({ severity: "warning", code: `editor/${code}`, message: `Parameter ${parameter.id} is ${verb} when unknown parameter ${param} matches` });
    }
    if (parameter.subgroup !== undefined && (typeof parameter.subgroup !== "string" || !parameter.subgroup)) error("subgroup", "has a subgroup that is not text");
    else if (parameter.subgroup && !parameter.group) out.push({ severity: "warning", code: "editor/subgroup", message: `Parameter ${parameter.id} has a subgroup but no group, so it is drawn without a heading` });
    for (const option of Array.isArray(parameter.options) ? parameter.options : [])
      if (isObject(option) && option.group !== undefined && typeof option.group !== "string") error("option-group", "has an option whose group is not text");
    if (parameter.inherits === undefined) continue;
    const inheritance = inheritanceOf(parameter);
    if (!inheritance || typeof inheritance.param !== "string") { error("inherits", 'inherits must be a parameter id or { "param": id, "blank"?: value }'); continue; }
    if (!byId.has(inheritance.param)) { error("inherits", `inherits from unknown parameter ${inheritance.param}`); continue; }
    if (inheritance.blank === null && (NO_NULL.has(parameter.control ?? "") || (!parameter.control && (parameter.min ?? parameter.max) !== undefined)))
      out.push({ severity: "warning", code: "editor/inherits-blank", message: `Parameter ${parameter.id} inherits without a blank its prop can hold; declare one, such as { "param": "${inheritance.param}", "blank": -1 }` });
    const seen = new Set([parameter.id]);
    for (let next: string | undefined = inheritance.param; next !== undefined;) {
      if (next === parameter.id) error("inherits-cycle", `inherits from itself through ${[...seen].join(", ")}`);
      if (seen.has(next)) break;
      seen.add(next);
      const parent = byId.get(next);
      next = parent && inheritanceOf(parent)?.param;
    }
  }
  return out;
}
