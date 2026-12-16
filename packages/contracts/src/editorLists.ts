import type { SelectOption } from "./definition.js";
import { entryRuleIssues, ruleConditions, ruleProblems, type VisibleRule } from "./editorRows.js";
import type { EditorKeyIssue } from "./editorShared.js";
import type { JsonValue } from "./values.js";

/**
 * Lists an editor edits item by item: a text prop holding a JSON array of
 * plain objects (`pulse.objects`), with the fields each item has. The editor
 * shows them as an outliner plus one form; the graph only ever sees the text.
 */
export interface EditorList {
  /** Stable key: a preset sets the list, and a shortcut reaches it, by this id. */
  readonly id: string;
  /** The node and text prop that hold the JSON array. */
  readonly node: string;
  readonly prop: string;
  readonly label?: string;
  /** Item key that identifies an item. Default `id`. */
  readonly idField?: string;
  /** Item key the outliner shows and renames. Defaults to `idField`. */
  readonly labelField?: string;
  /** Toggle field that shows or hides the item in the viewer; without it every item shows. */
  readonly showField?: string;
  readonly fields: readonly EditorListField[];
  /** Values a new item starts with, over the fields' own defaults. */
  readonly defaults?: Readonly<Record<string, JsonValue>>;
  /** Fewest and most items. `min` defaults to 0. */
  readonly min?: number;
  readonly max?: number;
  /** Entries listed beside the items that are not in the array. */
  readonly fixed?: readonly EditorListFixed[];
}

export type EditorListControl = "number" | "int" | "select" | "color" | "toggle" | "text" | "vector";

export interface EditorListField {
  readonly key: string;
  readonly label?: string;
  readonly control: EditorListControl;
  /** Range and step of a number, or of each component of a vector. */
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly options?: readonly SelectOption<"string">[];
  /** Components of a vector. Default 3. */
  readonly length?: 2 | 3;
  readonly default?: JsonValue;
  /** As on a published parameter, with `param` naming another field of the same item. */
  readonly visibleWhen?: VisibleRule;
  /** Published parameter that applies while the item holds null here or no value: drawn dimmed until edited, one click to revert. */
  readonly inherits?: string;
}

/** An entry such as "Ground": picking it (item id `fixed:<id>`) shows these published parameters. */
export interface EditorListFixed {
  readonly id: string;
  readonly label: string;
  readonly parameters: readonly string[];
  /** As on a published parameter: while it does not hold the entry is not listed, and its selection falls back to Scene. */
  readonly visibleWhen?: VisibleRule;
}

/** The parts of an EditorDeclaration these checks read. */
type ListedEditor = Readonly<{ parameters?: readonly Readonly<{ id: string }>[]; lists?: unknown; shortcuts?: unknown }>;

const CONTROLS: readonly unknown[] = ["number", "int", "select", "color", "toggle", "text", "vector"];
const ITEM_COLOR = /^(#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})|[a-z]+)$/i;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** A select field's values; `pickable` leaves out the disabled ones. */
export function listOptionValues(field: Pick<EditorListField, "options">, pickable = false): string[] {
  return (field.options ?? [])
    .filter((option) => !(pickable && typeof option === "object" && option.disabled))
    .map((option) => (typeof option === "object" ? option.value : option));
}

/** What is wrong with `value` for this field's control, or null. Ranges are not checked: editing clamps to them. */
export function listFieldProblem(field: EditorListField, value: unknown): string | null {
  if (value === null && field.inherits) return null;
  switch (field.control) {
    case "number": return isNumber(value) ? null : "expected a number";
    case "int": return Number.isInteger(value) ? null : "expected a whole number";
    case "toggle": return typeof value === "boolean" ? null : "expected true or false";
    case "text": return typeof value === "string" ? null : "expected text";
    case "color": return typeof value === "string" && ITEM_COLOR.test(value) ? null : "expected a hex colour or colour name";
    case "select": return listOptionValues(field).some((option) => option === value) ? null : "expected one of its options";
    case "vector": {
      const length = field.length ?? 3;
      return Array.isArray(value) && value.length === length && value.every(isNumber) ? null : `expected ${length} numbers`;
    }
  }
}

/** How many items each list holds, by list id: what a `visibleWhen` that names a list reads. Text that is no list counts as none. */
export function listCounts(lists: readonly EditorList[] | undefined, read: (list: EditorList) => unknown): Record<string, number> {
  return Object.fromEntries((lists ?? []).map((list) => {
    let value = read(list);
    if (typeof value === "string") { try { value = JSON.parse(value) as unknown; } catch { value = null; } }
    return [list.id, Array.isArray(value) ? value.length : 0];
  }));
}

/** Checks `editor.lists`, and the shortcuts that name a list field, against the declaration's own ids. */
export function validateEditorLists(editor: ListedEditor): EditorKeyIssue[] {
  return [...listIssues(editor), ...fieldShortcutIssues(editor)];
}

function fieldShortcutIssues(editor: ListedEditor): EditorKeyIssue[] {
  const { lists, shortcuts } = editor;
  const out: EditorKeyIssue[] = [];
  for (const shortcut of (Array.isArray(shortcuts) ? shortcuts : []) as unknown[]) {
    if (!isObject(shortcut) || shortcut.field === undefined) continue;
    const listId = shortcut.list ?? shortcut.param;
    const list = (Array.isArray(lists) ? lists as unknown[] : []).filter(isObject).find((candidate) => candidate.id === listId);
    const field = (Array.isArray(list?.fields) ? list.fields as unknown[] : []).filter(isObject).find((candidate) => candidate.key === shortcut.field);
    const problem = shortcut.cycle === undefined ? "has a field but no cycle"
      : !list ? `has a field, so ${shortcut.list === undefined ? "param" : "list"} must name a list, got ${JSON.stringify(listId)}`
      : field?.control !== "select" ? `cycles ${JSON.stringify(shortcut.field)}, which is not a select field of list ${list.id}`
      : null;
    if (problem) out.push({ severity: "error", code: "lists/shortcut-field", message: `Shortcut ${shortcut.key} ${problem}` });
  }
  return out;
}

function listIssues(editor: ListedEditor): EditorKeyIssue[] {
  const out: EditorKeyIssue[] = [];
  const error = (code: string, message: string) => out.push({ severity: "error", code: `lists/${code}`, message });
  const warn = (code: string, message: string) => out.push({ severity: "warning", code: `lists/${code}`, message });
  const { lists } = editor;
  if (lists === undefined) return out;
  if (!Array.isArray(lists)) {
    error("shape", "editor.lists must be a list");
    return out;
  }
  const params = new Set((editor.parameters ?? []).map((parameter) => parameter.id));
  const known = new Set<unknown>([...params, ...(lists as unknown[]).map((list) => (isObject(list) ? list.id : undefined))]);
  const ids = new Set<string>();
  for (const list of lists as unknown[]) {
    if (!isObject(list) || !isText(list.id)) { error("id", "Each editor list needs an id"); continue; }
    const name = `List ${list.id}`;
    if (ids.has(list.id)) error("duplicate-id", `List id ${list.id} is used twice`);
    ids.add(list.id);
    if (!isText(list.node) || !isText(list.prop)) error("target", `${name} needs a node and a prop`);
    const isCount = (value: unknown) => value === undefined || (Number.isInteger(value) && (value as number) >= 0);
    if (!isCount(list.min) || !isCount(list.max)) error("count", `${name} takes min and max as whole numbers of items`);
    else if (((list.min as number | undefined) ?? 0) > ((list.max as number | undefined) ?? Infinity)) error("count", `${name} has min above max`);

    const fields = new Map<string, EditorListField>();
    if (!Array.isArray(list.fields)) error("fields", `${name} needs a list of fields`);
    else for (const field of list.fields as unknown[]) {
      if (!isObject(field) || !isText(field.key)) { error("field-key", `Each field of list ${list.id} needs a key`); continue; }
      if (fields.has(field.key)) error("duplicate-field", `${name} has field ${field.key} twice`);
      const checked = checkField(field, `${name} field ${field.key}`, error);
      fields.set(field.key, checked);
      if (field.inherits !== undefined && !(typeof field.inherits === "string" && params.has(field.inherits)))
        error("inherits", `${name} field ${field.key} inherits from unknown parameter ${JSON.stringify(field.inherits)}`);
    }
    for (const [key, field] of fields) {
      const problems = ruleProblems(field.visibleWhen);
      for (const problem of problems) error("visible-when", `${name} field ${key} visibleWhen ${problem}`);
      if (!problems.length) for (const { param } of ruleConditions(field.visibleWhen))
        if (!fields.has(param)) warn("visible-when", `${name} field ${key} is shown when unknown field ${param} matches`);
    }

    for (const role of ["idField", "labelField", "showField"]) {
      const key = list[role];
      if (key === undefined) continue;
      const field = typeof key === "string" ? fields.get(key) : undefined;
      if (!field) error("named-field", `${name} ${role} names unknown field ${JSON.stringify(key)}`);
      else if (role === "showField" && field.control !== "toggle") error("named-field", `${name} showField ${key} must be a toggle`);
    }
    if (list.defaults !== undefined && !isObject(list.defaults)) error("default", `${name} defaults must be an object`);
    else for (const [key, value] of Object.entries(list.defaults ?? {})) {
      const field = fields.get(key);
      if (!field) { warn("default", `${name} defaults sets unknown field ${key}`); continue; }
      const problem = CONTROLS.includes(field.control) ? listFieldProblem(field, value) : null;
      if (problem) error("default", `${name} default for ${key}: ${problem}, got ${JSON.stringify(value)}`);
    }

    if (list.fixed !== undefined && !Array.isArray(list.fixed)) error("fixed", `${name} fixed must be a list`);
    else {
      const seen = new Set<string>();
      for (const entry of (list.fixed ?? []) as unknown[]) {
        if (!isObject(entry) || !isText(entry.id) || !isText(entry.label) || !Array.isArray(entry.parameters)) {
          error("fixed", `Each fixed entry of list ${list.id} needs an id, a label and parameters`);
          continue;
        }
        if (seen.has(entry.id)) error("duplicate-fixed", `${name} has fixed entry ${entry.id} twice`);
        seen.add(entry.id);
        for (const id of entry.parameters)
          if (!params.has(id)) error("fixed-parameter", `${name} fixed entry ${entry.id} shows unknown parameter ${id}`);
        for (const { severity, message } of entryRuleIssues(`${name} fixed entry ${entry.id}`, entry.visibleWhen, known))
          (severity === "error" ? error : warn)("visible-when", message);
      }
    }
  }
  return out;
}

/** Checks one field's control, options, range and default; returns it with malformed options dropped. */
function checkField(raw: Record<string, unknown>, name: string, error: (code: string, message: string) => void): EditorListField {
  const options = Array.isArray(raw.options) ? raw.options as unknown[] : [];
  const valid = options.filter((option) => typeof option === "string" || (isObject(option) && typeof option.value === "string"));
  const field = { ...raw, options: valid } as unknown as EditorListField;
  if (!CONTROLS.includes(raw.control)) {
    error("control", `${name} has unknown control ${JSON.stringify(raw.control)}`);
    return field;
  }
  if (raw.control === "select" && (!valid.length || valid.length < options.length)) error("options", `${name} needs options with text values`);
  if (raw.length !== undefined && raw.length !== 2 && raw.length !== 3) error("length", `${name} length must be 2 or 3`);
  const bounds = [raw.min, raw.max, raw.step];
  if (bounds.some((bound) => bound !== undefined && !isNumber(bound))) error("range", `${name} takes min, max and step as numbers`);
  else if (isNumber(raw.min) && isNumber(raw.max) && raw.min > raw.max) error("range", `${name} has min above max`);
  const problem = raw.default === undefined ? null : listFieldProblem(field, raw.default);
  if (problem) error("default", `${name} default: ${problem}, got ${JSON.stringify(raw.default)}`);
  return field;
}
