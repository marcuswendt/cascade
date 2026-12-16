import { entryRuleIssues, ruleHolds, type VisibleRule } from "./editorRows.js";
import type { EditorKeyIssue } from "./editorShared.js";
import type { JsonValue } from "./values.js";

/**
 * How the Editor panel lays its rows out beyond groups: tabs, folders with an
 * on/off switch, rows greyed out by `disabledWhen`, and parameters that share
 * one line (`row`, for X, Y and Z). Every key is optional; a declaration that
 * uses none of them draws exactly as before.
 */

/** A group (`Light`) or subgroup (`Light/Erosion`) heading, as the panel draws it. */
export interface EditorFolder {
  /** The heading it describes: a group name, or `group/subgroup`. */
  readonly group: string;
  /** The tab its rows sit under; a parameter's own `tab` wins. */
  readonly tab?: string;
  /** Published parameter id the switch in the heading writes. */
  readonly toggle?: string;
  /** What the switch writes when turned on. Defaults to the value it held before it was turned off, else `true` or `1`. */
  readonly on?: JsonValue;
  /** What the switch writes when turned off, and the value that reads as off. `false` for a bool, `0` otherwise. */
  readonly off?: JsonValue;
  /** Same shapes as `visibleWhen`: while it holds the heading and its rows are greyed out. */
  readonly disabledWhen?: VisibleRule;
}

type Layout = Readonly<{
  tabs?: readonly string[];
  folders?: readonly EditorFolder[];
  parameters?: readonly Readonly<{ id: string; group?: string; subgroup?: string; tab?: string; row?: string; disabledWhen?: VisibleRule }>[];
}>;
type Parameter = NonNullable<Layout["parameters"]>[number];

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const same = (a: unknown, b: unknown) => Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b);

/** The folder declared for a heading key (`Light`, `Light/Fog`), if any. */
export function folderFor(editor: Layout | undefined, key: string): EditorFolder | undefined {
  return Array.isArray(editor?.folders) ? editor.folders.find((folder) => isObject(folder) && folder.group === key) : undefined;
}

/** The tab a parameter sits under: its own, else its subgroup's folder's, else its group's; undefined when none says. */
function parameterTab(editor: Layout | undefined, parameter: Parameter): string | undefined {
  if (parameter.tab) return parameter.tab;
  const group = parameter.group ?? "";
  return (parameter.subgroup ? folderFor(editor, `${group}/${parameter.subgroup}`)?.tab : undefined) ?? folderFor(editor, group)?.tab;
}

/**
 * The tabs the panel shows: `editor.tabs` in order, then tabs named only by a
 * parameter or folder, in first-use order. Empty when nothing names a tab, so
 * the panel draws no tab bar.
 */
export function editorTabs(editor: Layout | undefined): string[] {
  const out = Array.isArray(editor?.tabs) ? editor.tabs.filter((tab): tab is string => typeof tab === "string" && tab !== "") : [];
  const add = (tab: unknown) => { if (typeof tab === "string" && tab && !out.includes(tab)) out.push(tab); };
  for (const parameter of editor?.parameters ?? []) add(parameterTab(editor, parameter));
  return out;
}

/** Whether a parameter is drawn under `tab`; one that names no tab sits under the first. */
export function inTab(editor: Layout | undefined, parameter: Parameter, tab: string, tabs: readonly string[]): boolean {
  const own = parameterTab(editor, parameter);
  return (own && tabs.includes(own) ? own : tabs[0]) === tab;
}

/** What a folder's switch reads as off. */
export function switchOff(folder: EditorFolder, value: unknown): JsonValue {
  return folder.off !== undefined ? folder.off : typeof value === "boolean" ? false : 0;
}

/** Whether a folder's switch is on at these values (by published id); null when it has no switch. */
export function switchOn(folder: EditorFolder | undefined, values: Readonly<Record<string, unknown>>): boolean | null {
  if (!folder?.toggle) return null;
  const value = values[folder.toggle];
  return value !== undefined && value !== null && value !== "" && !same(value, switchOff(folder, value));
}

/** What turning a switch on writes: what it held before (`previous`), else `on`, else `true` or `1`. */
export function switchOnValue(folder: EditorFolder, current: unknown, previous: unknown): JsonValue {
  const off = switchOff(folder, current);
  if (previous !== undefined && previous !== null && !same(previous, off)) return previous as JsonValue;
  if (folder.on !== undefined) return folder.on;
  return typeof off === "boolean" ? !off : 1;
}

/** Whether a heading is greyed out: its `disabledWhen` holds, or its switch is off. */
function folderDisabled(folder: EditorFolder | undefined, values: Readonly<Record<string, unknown>>): boolean {
  return !!folder && ((folder.disabledWhen !== undefined && ruleHolds(folder.disabledWhen, values)) || switchOn(folder, values) === false);
}

/**
 * Whether a row is greyed out: its own `disabledWhen` holds, or a heading it
 * sits under (`within`, keys outermost first) is greyed out. A folder's own
 * switch parameter stays live inside it, so it can be turned back on.
 */
export function rowDisabled(editor: Layout | undefined, parameter: Parameter, within: readonly string[], values: Readonly<Record<string, unknown>>): boolean {
  if (parameter.disabledWhen !== undefined && ruleHolds(parameter.disabledWhen, values)) return true;
  return within.some((key) => {
    const folder = folderFor(editor, key);
    if (folder?.toggle === parameter.id) return folder.disabledWhen !== undefined && ruleHolds(folder.disabledWhen, values);
    return folderDisabled(folder, values);
  });
}

/**
 * A heading as the panel draws it: its switch (null without one), whether it
 * is greyed out, and whether the switch is locked, because something other
 * than the switch itself greys it out (its `disabledWhen`, or the group around
 * a subgroup).
 */
export function headingState(editor: Layout | undefined, key: string, values: Readonly<Record<string, unknown>>): { switchOn: boolean | null; disabled: boolean; locked: boolean } {
  const folder = folderFor(editor, key);
  const slash = key.indexOf("/");
  const outer = slash > 0 && folderDisabled(folderFor(editor, key.slice(0, slash)), values);
  const locked = outer || (folder?.disabledWhen !== undefined && ruleHolds(folder.disabledWhen, values));
  const on = switchOn(folder, values);
  return { switchOn: on, disabled: locked || on === false, locked };
}

/** Checks `tabs`, `folders`, and each parameter's `tab` and `row`. Codes are `editor/<code>`. */
export function validateEditorLayout(editor: Layout): EditorKeyIssue[] {
  const out: EditorKeyIssue[] = [];
  const error = (code: string, message: string) => out.push({ severity: "error", code: `editor/${code}`, message });
  const warn = (code: string, message: string) => out.push({ severity: "warning", code: `editor/${code}`, message });
  const parameters = editor.parameters ?? [];
  const ids = new Set(parameters.map((p) => p.id));
  const tabs: unknown = editor.tabs;
  const declared = Array.isArray(tabs) ? tabs : [];
  if (tabs !== undefined) {
    if (!Array.isArray(tabs) || tabs.some((tab) => typeof tab !== "string" || !tab)) error("tabs", "editor.tabs must be a list of tab names");
    else if (new Set(tabs).size < tabs.length) error("tabs", "editor.tabs names a tab twice");
  }
  const checkTab = (name: string, tab: unknown) => {
    if (tab === undefined) return;
    if (typeof tab !== "string" || !tab) error("tab", `${name} has a tab that is not text`);
    else if (declared.length && !declared.includes(tab)) warn("tab", `${name} sits under tab ${JSON.stringify(tab)}, which editor.tabs does not list; it is drawn after them`);
  };
  const rows = new Map<string, number>();
  for (const parameter of parameters) {
    checkTab(`Parameter ${parameter.id}`, parameter.tab);
    if (parameter.row === undefined) continue;
    if (typeof parameter.row !== "string" || !parameter.row) { error("row", `Parameter ${parameter.id} has a row that is not text`); continue; }
    const key = `${parameter.group ?? ""}/${parameter.subgroup ?? ""}/${parameter.row}`;
    rows.set(key, (rows.get(key) ?? 0) + 1);
  }
  for (const [key, count] of rows) if (count < 2) warn("row", `Row ${JSON.stringify(key.split("/").pop())} holds one parameter in its group, so it is drawn as an ordinary row`);
  const folders: unknown = editor.folders;
  if (folders === undefined) return out;
  if (!Array.isArray(folders)) { error("folders", "editor.folders must be a list"); return out; }
  const headings = new Set(parameters.flatMap((p) => (!p.group ? [] : p.subgroup ? [p.group, `${p.group}/${p.subgroup}`] : [p.group])));
  const seen = new Set<string>();
  for (const folder of folders as unknown[]) {
    if (!isObject(folder) || typeof folder.group !== "string" || !folder.group) { error("folders", 'Each editor folder needs a "group": a group name, or "group/subgroup"'); continue; }
    const name = `Folder ${folder.group}`;
    if (seen.has(folder.group)) error("duplicate-folder", `${name} is declared twice`);
    seen.add(folder.group);
    if (!headings.has(folder.group)) warn("folder", `${name} names no group or subgroup a parameter uses`);
    checkTab(name, folder.tab);
    if (folder.toggle !== undefined && (typeof folder.toggle !== "string" || !ids.has(folder.toggle)))
      error("folder-toggle", `${name} switches unknown parameter ${JSON.stringify(folder.toggle)}`);
    if (folder.toggle === undefined && (folder.on !== undefined || folder.off !== undefined)) warn("folder-toggle", `${name} has on or off but no toggle`);
    if (folder.off !== undefined && typeof folder.off !== "boolean" && typeof folder.off !== "number" && folder.on === undefined)
      error("folder-toggle", `${name} switches off to ${JSON.stringify(folder.off)}, so it needs an on value too`);
    for (const { severity, message } of entryRuleIssues(name, folder.disabledWhen, ids))
      (severity === "error" ? error : warn)("disabled-when", message.replace(" visibleWhen ", " disabledWhen ").replace(" is shown when ", " is greyed out when "));
  }
  return out;
}
