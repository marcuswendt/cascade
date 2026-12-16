import type { VisibleRule } from "./editorRows.js";
import type { EditorKeyIssue } from "./editorShared.js";
import type { JsonValue } from "./values.js";

/**
 * Scripted buttons and linked controls. A button runs a short declared list of
 * actions on the editor's own published parameters; a link makes one
 * parameter drive others. Both read and write published ids of this editor
 * only, so an exported page can reach nothing else: a target outside the
 * editor is a declaration error, and the expression evaluator below reads a
 * values map and nothing more (no `eval`, `Function`, globals, DOM or network).
 */

/** One step of a button. `params` and `group` (`Light`, `Light/Fog`) name the targets; both may be given. */
export type EditorAction = Readonly<{
  do: "set" | "reset" | "randomise" | "step" | "copy";
  params?: readonly string[];
  group?: string;
  /** set: one value for every target. */
  value?: JsonValue;
  /** set: a value per published id. */
  values?: Readonly<Record<string, JsonValue>>;
  /** set: a number from other published values (`size * 2`). */
  expression?: string;
  /** step: added to a number, or how many options a select moves (wrapping). */
  by?: number;
  /** copy: the published id whose value is copied into the targets. */
  from?: string;
}>;

/** A row that is a button. Placement keys are the parameters' own. */
export interface EditorButton {
  readonly id: string;
  readonly label?: string;
  readonly help?: string;
  readonly group?: string;
  readonly subgroup?: string;
  readonly tab?: string;
  readonly order?: number;
  readonly visibleWhen?: VisibleRule;
  readonly disabledWhen?: VisibleRule;
  readonly actions: readonly EditorAction[];
}

/** Moving `from` moves `to`: the same value, plus `by`, times `by`, or an expression of `value` and other published ids. */
export interface EditorLink {
  readonly from: string;
  readonly to: string | readonly string[];
  readonly mode?: "mirror" | "offset" | "scale" | "expression";
  readonly by?: number;
  readonly expression?: string;
}

type Param = Readonly<{ id: string; group?: string; subgroup?: string; min?: number; max?: number; control?: string; options?: readonly unknown[] }>;
type Scripted = Readonly<{ parameters?: readonly Param[]; buttons?: readonly EditorButton[]; links?: readonly EditorLink[] }>;
type Values = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const FUNCTIONS: Record<string, (...args: number[]) => number> = {
  min: Math.min, max: Math.max, abs: Math.abs, round: Math.round, floor: Math.floor, ceil: Math.ceil, sqrt: Math.sqrt,
  sin: Math.sin, cos: Math.cos, pow: Math.pow, clamp: (x, lo, hi) => Math.min(hi!, Math.max(lo!, x!)), lerp: (a, b, t) => a! + (b! - a!) * t!,
};
const TOKEN = /\s*(?:(\d+\.?\d*(?:e[+-]?\d+)?|\.\d+)|([A-Za-z_][\w.:-]*)|(.))/gy;

/**
 * Parse an expression into a function of a values map: numbers, published
 * ids, `+ - * / %`, parentheses and the functions above. Throws on anything
 * else; `names` collects every id it reads, so validation can check them.
 */
function compile(text: string, names: Set<string> = new Set()): (values: Values) => number {
  const tokens: { num?: number; name?: string; op?: string }[] = [];
  TOKEN.lastIndex = 0;
  for (let match; TOKEN.lastIndex < text.length && (match = TOKEN.exec(text));) {
    if (match[1] !== undefined) tokens.push({ num: Number(match[1]) });
    else if (match[2] !== undefined) tokens.push({ name: match[2] });
    else if (match[3] !== undefined && match[3].trim()) tokens.push({ op: match[3] });
  }
  let at = 0;
  const peek = () => tokens[at], take = (op: string) => (tokens[at]?.op === op ? (at += 1, true) : false);
  type Node = (values: Values) => number;
  const binary = (next: () => Node, ops: Record<string, (a: number, b: number) => number>): Node => {
    let left = next();
    for (let op = peek()?.op; op && ops[op]; op = peek()?.op) {
      at += 1;
      const a = left, b = next(), f = ops[op];
      left = (values) => f(a(values), b(values));
    }
    return left;
  };
  const sum = (): Node => binary(product, { "+": (a, b) => a + b, "-": (a, b) => a - b });
  const product = (): Node => binary(unary, { "*": (a, b) => a * b, "/": (a, b) => a / b, "%": (a, b) => a % b });
  const unary = (): Node => {
    if (take("-")) { const inner = unary(); return (values) => -inner(values); }
    const token = tokens[at++];
    if (!token) throw new Error("ends too soon");
    if (token.num !== undefined) { const n = token.num; return () => n; }
    if (token.op === "(") { const inner = sum(); if (!take(")")) throw new Error("misses a )"); return inner; }
    if (token.name !== undefined && take("(")) {
      const f = Object.prototype.hasOwnProperty.call(FUNCTIONS, token.name) ? FUNCTIONS[token.name]! : undefined;
      if (!f) throw new Error(`calls unknown function ${token.name}`);
      const args: Node[] = [];
      if (!take(")")) { do args.push(sum()); while (take(",")); if (!take(")")) throw new Error("misses a )"); }
      return (values) => f(...args.map((arg) => arg(values)));
    }
    if (token.name !== undefined) {
      const name = token.name;
      names.add(name);
      return (values) => { const v = values[name]; return typeof v === "number" ? v : typeof v === "boolean" ? Number(v) : NaN; };
    }
    throw new Error(`has an unexpected ${token.op}`);
  };
  const root = sum();
  if (at < tokens.length) throw new Error(`has an unexpected ${tokens[at]!.op ?? tokens[at]!.name ?? tokens[at]!.num}`);
  return root;
}

/** The published ids an action writes: its `params`, then every parameter under its `group` heading. */
function targetsOf(action: EditorAction, parameters: readonly Param[]): string[] {
  const out = [...(Array.isArray(action.params) ? action.params : [])];
  if (typeof action.group === "string" && action.group) {
    const [group, sub] = action.group.split("/");
    for (const p of parameters) if (p.group === group && (!sub || p.subgroup === sub) && !out.includes(p.id)) out.push(p.id);
  }
  return out;
}

const listOf = (to: EditorLink["to"]): string[] => (Array.isArray(to) ? [...to] : [to as string]);

/** The links not caught in a cycle, in an order where each runs after whatever drives its source. */
function orderedLinks(links: readonly EditorLink[]): { ordered: EditorLink[]; cyclic: string[] } {
  const drives = new Map<string, string[]>();
  for (const link of links) drives.set(link.from, [...(drives.get(link.from) ?? []), ...listOf(link.to)]);
  const cyclic = new Set<string>();
  const reaches = (start: string) => {
    const seen = new Set<string>(), stack = [...(drives.get(start) ?? [])];
    while (stack.length) { const id = stack.pop()!; if (id === start) return true; if (!seen.has(id)) { seen.add(id); stack.push(...(drives.get(id) ?? [])); } }
    return false;
  };
  for (const id of drives.keys()) if (reaches(id)) cyclic.add(id);
  return { ordered: links.filter((link) => !cyclic.has(link.from)), cyclic: [...cyclic] };
}

const fit = (p: Param | undefined, v: number) => {
  const n = Math.min(p?.max ?? Infinity, Math.max(p?.min ?? -Infinity, v));
  return p?.control === "int" || p?.control === "seed" ? Math.round(n) : n;
};

/** What a link writes into one target when its source holds `value`; undefined writes nothing. */
function linkValue(link: EditorLink, target: Param | undefined, value: unknown, values: Values): unknown {
  const mode = link.mode ?? "mirror";
  if (mode === "mirror") return typeof value === "number" ? fit(target, value) : value;
  if (typeof value !== "number") return undefined;
  const n = mode === "offset" ? value + (link.by ?? 0) : mode === "scale" ? value * (link.by ?? 1)
    : compile(link.expression ?? "")({ ...values, value });
  return Number.isFinite(n) ? fit(target, n) : undefined;
}

/**
 * What the links write after `changes` (published id to new value): each
 * driven parameter's new value, following chains in order. Links in a cycle
 * do nothing. The changes themselves are not repeated in the result.
 */
export function linkedChanges(editor: Scripted | undefined, changes: Values, values: Values): Record<string, unknown> {
  const links = Array.isArray(editor?.links) ? editor.links.filter(isObject) as unknown as EditorLink[] : [];
  if (!links.length) return {};
  const byId = new Map((editor?.parameters ?? []).map((p) => [p.id, p]));
  const current: Record<string, unknown> = { ...values, ...changes };
  const moved = new Set(Object.keys(changes)), out: Record<string, unknown> = {};
  const { ordered } = orderedLinks(links);
  for (let pass = 0, again = true; again && pass <= ordered.length; pass += 1) {
    again = false;
    for (const link of ordered) {
      if (!moved.has(link.from)) continue;
      for (const id of listOf(link.to)) {
        if (!byId.has(id) || id in changes) continue;
        let next: unknown;
        try { next = linkValue(link, byId.get(id), current[link.from], current); } catch { next = undefined; }
        if (next === undefined || JSON.stringify(next) === JSON.stringify(current[id])) continue;
        current[id] = out[id] = next;
        if (!moved.has(id)) { moved.add(id); again = true; }
      }
    }
  }
  return out;
}

/** A select's choices as values. */
const choices = (p: Param | undefined) => (p?.options ?? []).map((o) => (isObject(o) && "value" in o ? o.value : o));

/**
 * What pressing a button writes, by published id: its actions in order, each
 * reading what the ones before it wrote, then what the links write after them.
 * `defaults` are the values `reset` returns to; `random` is injectable for tests.
 */
export function buttonChanges(editor: Scripted | undefined, button: EditorButton, values: Values, defaults: Values, random: () => number = Math.random): Record<string, unknown> {
  const parameters = editor?.parameters ?? [];
  const byId = new Map(parameters.map((p) => [p.id, p]));
  const current: Record<string, unknown> = { ...values };
  const out: Record<string, unknown> = {};
  const write = (id: string, value: unknown) => { if (byId.has(id) && value !== undefined) current[id] = out[id] = value; };
  for (const entry of Array.isArray(button.actions) ? button.actions as readonly unknown[] : []) {
    if (!isObject(entry)) continue;
    const action = entry as unknown as EditorAction;
    if (action.do === "set" && isObject(action.values)) for (const [id, value] of Object.entries(action.values)) write(id, value);
    for (const id of targetsOf(action, parameters)) {
      const p = byId.get(id), now = current[id];
      if (action.do === "set") {
        if (action.expression !== undefined) { let n = NaN; try { n = compile(action.expression)(current); } catch { /* writes nothing */ } if (Number.isFinite(n)) write(id, fit(p, n)); }
        else if ("value" in action) write(id, typeof action.value === "number" ? fit(p, action.value) : action.value);
      } else if (action.do === "reset") write(id, defaults[id]);
      else if (action.do === "copy" && typeof action.from === "string" && byId.has(action.from)) write(id, current[action.from]);
      else if (action.do === "step") {
        const list = choices(p), by = action.by ?? 1;
        if (list.length) { const at = list.findIndex((c) => Object.is(c, now)); write(id, list[(((at < 0 ? (by > 0 ? -1 : 0) : at) + by) % list.length + list.length) % list.length]); }
        else if (typeof now === "number") write(id, fit(p, now + by));
      } else if (action.do === "randomise") {
        const list = choices(p);
        if (list.length) write(id, list[Math.floor(random() * list.length) % list.length]);
        else if (typeof now === "boolean" || p?.control === "bool") write(id, random() < 0.5);
        else if (p?.min !== undefined && p.max !== undefined) write(id, fit(p, p.min + random() * (p.max - p.min)));
        else if (p?.control === "seed") write(id, Math.floor(random() * 100000));
      }
    }
  }
  return { ...out, ...linkedChanges(editor, out, values) };
}

/** Checks `buttons` and `links` against the editor's own published ids. Codes are `editor/<code>`. */
export function validateEditorScripts(editor: Scripted): EditorKeyIssue[] {
  const out: EditorKeyIssue[] = [];
  const error = (code: string, message: string) => out.push({ severity: "error", code: `editor/${code}`, message });
  const parameters = editor.parameters ?? [];
  const ids = new Set(parameters.map((p) => p.id));
  const expression = (name: string, text: unknown) => {
    if (typeof text !== "string" || !text.trim()) return error("expression", `${name} needs an expression as text`);
    const names = new Set<string>();
    try { compile(text, names); } catch (problem) { return error("expression", `${name} expression ${(problem as Error).message}`); }
    for (const id of names) if (id !== "value" || !name.startsWith("Link")) if (!ids.has(id)) error("expression", `${name} expression reads ${id}, which is not a published parameter of this editor`);
  };
  const buttons: unknown = editor.buttons;
  if (buttons !== undefined) {
    if (!Array.isArray(buttons)) error("buttons", "editor.buttons must be a list");
    else {
      const seen = new Set<string>();
      for (const button of buttons as unknown[]) {
        if (!isObject(button) || typeof button.id !== "string" || !button.id) { error("buttons", "Each editor button needs an id"); continue; }
        const name = `Button ${button.id}`;
        if (seen.has(button.id) || ids.has(button.id)) error("duplicate-button", `${name} uses an id a parameter or another button has`);
        seen.add(button.id);
        if (!Array.isArray(button.actions) || !button.actions.length) { error("button-action", `${name} needs a list of actions`); continue; }
        for (const action of button.actions as unknown[]) {
          if (!isObject(action) || !["set", "reset", "randomise", "step", "copy"].includes(action.do as string)) {
            error("button-action", `${name} has an action whose "do" is not set, reset, randomise, step or copy`); continue;
          }
          const targets = [...(Array.isArray(action.params) ? action.params : []), ...(isObject(action.values) ? Object.keys(action.values) : [])];
          if (action.params !== undefined && !Array.isArray(action.params)) error("button-action", `${name} needs a list for params`);
          for (const id of targets) if (!ids.has(id as string)) error("button-target", `${name} writes ${JSON.stringify(id)}, which is not a published parameter of this editor`);
          if (action.group !== undefined && !(typeof action.group === "string" && targetsOf(action as EditorAction, parameters).length))
            error("button-target", `${name} names group ${JSON.stringify(action.group)}, which holds no published parameter`);
          if (!targets.length && action.group === undefined) error("button-target", `${name} has a ${action.do} action with no params or group`);
          if (action.do === "copy" && !(typeof action.from === "string" && ids.has(action.from))) error("button-target", `${name} copies from ${JSON.stringify(action.from)}, which is not a published parameter of this editor`);
          if (action.do === "step" && action.by !== undefined && !(typeof action.by === "number" && Number.isFinite(action.by))) error("button-action", `${name} steps by a number`);
          if (action.do === "set" && action.expression !== undefined) expression(name, action.expression);
        }
      }
    }
  }
  const links: unknown = editor.links;
  if (links === undefined) return out;
  if (!Array.isArray(links)) { error("links", "editor.links must be a list"); return out; }
  const driven = new Set<string>();
  const valid: EditorLink[] = [];
  for (const link of links as unknown[]) {
    if (!isObject(link) || typeof link.from !== "string" || !(typeof link.to === "string" || Array.isArray(link.to))) { error("links", 'Each link needs "from" and "to"'); continue; }
    const name = `Link from ${link.from}`;
    if (!ids.has(link.from)) error("link-param", `${name} reads a parameter that is not published in this editor`);
    for (const id of listOf(link.to as EditorLink["to"])) {
      if (!ids.has(id)) error("link-param", `${name} drives ${JSON.stringify(id)}, which is not a published parameter of this editor`);
      else if (driven.has(id)) error("link-target", `${name} drives ${id}, which another link drives too`);
      else if (id === link.from) error("link-cycle", `${name} drives itself`);
      driven.add(id);
    }
    const mode = link.mode ?? "mirror";
    if (!["mirror", "offset", "scale", "expression"].includes(mode as string)) error("link-mode", `${name} has mode ${JSON.stringify(mode)}; use mirror, offset, scale or expression`);
    if ((mode === "offset" || mode === "scale") && !(typeof link.by === "number" && Number.isFinite(link.by))) error("link-mode", `${name} needs a number "by" for ${mode}`);
    if (mode === "expression") expression(name, link.expression);
    valid.push(link as unknown as EditorLink);
  }
  const { cyclic } = orderedLinks(valid);
  if (cyclic.length) error("link-cycle", `Links go round in a cycle through ${cyclic.join(", ")}`);
  return out;
}
