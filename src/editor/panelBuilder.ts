/**
 * Arranging the Editor panel by hand ("Build panel"): pure edits of the
 * document's `editor` section, the same keys Editor mode and `cascade export`
 * read (`group`, `subgroup`, `order`, `tab`, `row`, `visibleWhen`,
 * `disabledWhen`, `groups`, `tabs`, `folders`). Each returns a new section, or
 * the same object when nothing changes, so the panel records one undo step
 * per edit and none for a drop that moves nothing. Keys it does not touch,
 * known or not, are carried over as they are.
 */
import type { EditorDeclaration, EditorFolder, PublishedParameter, VisibleRule } from '../../packages/contracts/src/index.js';
import { publishedParameterGroups } from './publishedRows';

type Section = EditorDeclaration;
type Fields = Record<string, unknown>;

/** Where a dragged parameter lands: a group (`''` for none), optionally a subgroup, before or after another parameter. */
export interface Place {
  readonly group: string;
  readonly subgroup?: string;
  readonly before?: string;
  readonly after?: string;
}

/** The object with `patch` applied: undefined or `''` deletes the key; other keys stay as they are. */
function patched<T extends object>(item: T, patch: Fields): T {
  const next: Fields = { ...(item as Fields) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined || value === '') delete next[key];
    else next[key] = value;
  }
  return next as T;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** The section with `next` in place, or the very same section when nothing changed. */
const settle = (editor: Section, next: Section): Section => (same(editor, next) ? editor : next);

/** A group's parameters as the panel draws them: its own rows, then each subgroup in first-use order. */
function drawnOrder(parameters: readonly PublishedParameter[]): PublishedParameter[] {
  const subs = [...new Set(parameters.flatMap(parameter => parameter.subgroup || []))];
  return [...parameters.filter(parameter => !parameter.subgroup), ...subs.flatMap(sub => parameters.filter(parameter => parameter.subgroup === sub))];
}

/** Every group's parameters in drawn order, by group name (`''` for ungrouped). */
function groupOrder(editor: Section, group: string): PublishedParameter[] {
  return drawnOrder(publishedParameterGroups(editor).find(item => item.name === group)?.parameters ?? []);
}

/** The heading keys in drawn order (`Light`, `Light/Fog`), for menus. */
export function headingKeys(editor: Section | undefined): string[] {
  if (!editor) return [];
  return publishedParameterGroups(editor).filter(group => group.name).flatMap(group => [
    group.name, ...[...new Set(drawnOrder(group.parameters).flatMap(parameter => parameter.subgroup || []))].map(sub => `${group.name}/${sub}`),
  ]);
}

/** `Light/Fog` as `{ group: 'Light', subgroup: 'Fog' }`. */
export function splitKey(key: string): { group: string; subgroup?: string } {
  const slash = key.indexOf('/');
  return slash > 0 ? { group: key.slice(0, slash), subgroup: key.slice(slash + 1) } : { group: key };
}

/**
 * Move a parameter into a group or subgroup, before or after another one, or
 * at the end. The target group's `order` is renumbered from 1 in drawn order.
 * Leaving its group or subgroup drops its `row`, which only holds within one.
 */
export function placeParameter(editor: Section, id: string, place: Place): Section {
  const moving = editor.parameters?.find(parameter => parameter.id === id);
  if (!moving) return editor;
  const group = place.group, subgroup = group ? place.subgroup || undefined : undefined;
  const left = (moving.group ?? '') !== group || (moving.subgroup || undefined) !== subgroup;
  const moved = patched(moving, { group: group || undefined, subgroup, ...(left ? { row: undefined } : {}) });
  const sequence = groupOrder(editor, group).filter(parameter => parameter.id !== id);
  let at = sequence.length;
  const anchor = sequence.findIndex(parameter => parameter.id === (place.before ?? place.after));
  if (anchor >= 0) at = place.before !== undefined ? anchor : anchor + 1;
  else if (subgroup) {
    const last = sequence.map(parameter => parameter.subgroup).lastIndexOf(subgroup);
    if (last >= 0) at = last + 1;
  } else at = sequence.filter(parameter => !parameter.subgroup).length;
  sequence.splice(at, 0, moved);
  const orders = new Map(drawnOrder(sequence).map((parameter, index) => [parameter.id, index + 1]));
  const parameters = (editor.parameters ?? []).map(parameter => {
    const base = parameter.id === id ? moved : parameter;
    return orders.has(parameter.id) ? patched(base, { order: orders.get(parameter.id) }) : base;
  });
  const groups = group && Array.isArray(editor.groups) && !editor.groups.includes(group) ? { groups: [...editor.groups, group] } : {};
  return settle(editor, { ...editor, ...groups, parameters });
}

/** Within its own group and subgroup, one place up (-1) or down (+1); the same section at either end. */
export function stepParameter(editor: Section, id: string, delta: -1 | 1): Section {
  const moving = editor.parameters?.find(parameter => parameter.id === id);
  if (!moving) return editor;
  const siblings = groupOrder(editor, moving.group ?? '').filter(parameter => (parameter.subgroup || '') === (moving.subgroup || ''));
  const index = siblings.findIndex(parameter => parameter.id === id), target = siblings[index + delta];
  if (!target) return editor;
  const place = { group: moving.group ?? '', subgroup: moving.subgroup };
  return placeParameter(editor, id, delta < 0 ? { ...place, before: target.id } : { ...place, after: target.id });
}

/** `editor.groups` in drawn order with `name` moved before `before` (or to the end of the named groups). */
export function placeGroup(editor: Section, name: string, before?: string): Section {
  if (!name || name === before) return editor;
  const drawn = publishedParameterGroups(editor).map(group => group.name).filter(Boolean);
  const names = [...drawn, ...(editor.groups ?? []).filter(group => !drawn.includes(group))].filter(group => group !== name);
  const at = before ? names.indexOf(before) : -1;
  names.splice(at >= 0 ? at : drawn.filter(group => group !== name).length, 0, name);
  return settle(editor, { ...editor, groups: names });
}

/**
 * Move a subgroup's parameters, keeping their subgroup name: before another
 * subgroup of `group`, or to the end of `group` (which may be another group).
 */
export function placeSubgroup(editor: Section, from: string, group: string, before?: string): Section {
  const source = splitKey(from);
  if (!source.subgroup) return editor;
  const members = groupOrder(editor, source.group).filter(parameter => parameter.subgroup === source.subgroup);
  const anchor = before ? groupOrder(editor, group).find(parameter => parameter.subgroup === before && parameter.subgroup !== source.subgroup) : undefined;
  let next = editor;
  for (const parameter of members) {
    next = placeParameter(next, parameter.id, anchor ? { group, subgroup: source.subgroup, before: anchor.id } : { group, subgroup: source.subgroup });
  }
  return next;
}

/** The folder for a heading key with `patch` applied; a folder left with only its `group` is dropped. */
export function patchFolder(editor: Section, key: string, patch: Fields): Section {
  const folders = Array.isArray(editor.folders) ? editor.folders : [];
  const index = folders.findIndex(folder => folder?.group === key);
  const folder = patched(index >= 0 ? folders[index]! : ({ group: key } as EditorFolder), patch);
  const empty = Object.keys(folder).every(name => name === 'group');
  const next = index >= 0 ? folders.map((item, at) => (at === index ? folder : item)).filter((item, at) => !(at === index && empty))
    : empty ? folders : [...folders, folder];
  const rest = { ...editor } as Fields;
  if (next.length) rest.folders = next;
  else delete rest.folders;
  return settle(editor, rest as unknown as Section);
}

/** `editor.tabs` with `tab` at the end, when it is not already there. */
export function addTab(editor: Section, tab: string): Section {
  const name = tab.trim(), tabs = Array.isArray(editor.tabs) ? editor.tabs : [];
  return !name || tabs.includes(name) ? editor : { ...editor, tabs: [...tabs, name] };
}

/** A parameter under a tab (undefined: back to its folder's). */
export function setParameterTab(editor: Section, id: string, tab: string | undefined): Section {
  const named = tab ? addTab(editor, tab) : editor;
  return settle(editor, { ...named, parameters: (named.parameters ?? []).map(parameter => (parameter.id === id ? patched(parameter, { tab }) : parameter)) });
}

/**
 * A group or subgroup heading under a tab: its folder's `tab`, and the
 * parameters under it drop their own `tab` so they follow the folder.
 */
export function setHeadingTab(editor: Section, key: string, tab: string | undefined): Section {
  const { group, subgroup } = splitKey(key);
  const named = patchFolder(tab ? addTab(editor, tab) : editor, key, { tab });
  const under = (parameter: PublishedParameter) => parameter.group === group && (!subgroup || parameter.subgroup === subgroup);
  return settle(editor, { ...named, parameters: (named.parameters ?? []).map(parameter => (under(parameter) ? patched(parameter, { tab: undefined }) : parameter)) });
}

/** A heading's on/off switch: a published parameter id, or none (which also drops its `on` and `off`). */
export function setFolderToggle(editor: Section, key: string, id: string | undefined): Section {
  return patchFolder(editor, key, id ? { toggle: id } : { toggle: undefined, on: undefined, off: undefined });
}

/** `Scale X` and `Scale Y` give `Scale`; otherwise the label of the one dropped on. */
function rowName(a: PublishedParameter, b: PublishedParameter): string {
  const left = a.label ?? a.id, right = b.label ?? b.id;
  let n = 0;
  while (n < left.length && left[n] === right[n]) n += 1;
  const common = left.slice(0, n).replace(/[\s._-]+\w?$/, '').trim();
  return common || left;
}

/**
 * Put a parameter on the same X/Y/Z line as `target`: both share the target's
 * `row` name (or one made from their labels), and the dragged one moves to the
 * target's group and subgroup, after the line's last member.
 */
export function joinRow(editor: Section, id: string, targetId: string): Section {
  const parameters = editor.parameters ?? [];
  const moving = parameters.find(parameter => parameter.id === id), target = parameters.find(parameter => parameter.id === targetId);
  if (!moving || !target || id === targetId) return editor;
  const name = target.row || rowName(target, moving);
  const line = groupOrder(editor, target.group ?? '').filter(parameter => parameter.id !== id && (parameter.id === targetId || (target.row && parameter.row === target.row && (parameter.subgroup || '') === (target.subgroup || ''))));
  const placed = placeParameter(editor, id, { group: target.group ?? '', subgroup: target.subgroup, after: line[line.length - 1]?.id ?? targetId });
  return settle(editor, { ...placed, parameters: (placed.parameters ?? []).map(parameter => (parameter.id === id || parameter.id === targetId ? patched(parameter, { row: name }) : parameter)) });
}

/** Take a parameter off its line; a line left with one member is dissolved too. */
export function leaveRow(editor: Section, id: string): Section {
  const moving = editor.parameters?.find(parameter => parameter.id === id);
  if (!moving?.row) return editor;
  const key = (parameter: PublishedParameter) => `${parameter.group ?? ''}/${parameter.subgroup ?? ''}/${parameter.row}`;
  const rest = (editor.parameters ?? []).filter(parameter => parameter.id !== id && parameter.row && key(parameter) === key(moving));
  const drop = new Set([id, ...(rest.length === 1 ? [rest[0]!.id] : [])]);
  return { ...editor, parameters: (editor.parameters ?? []).map(parameter => (drop.has(parameter.id) ? patched(parameter, { row: undefined }) : parameter)) };
}

/** A parameter's `visibleWhen` or `disabledWhen`; undefined clears it. */
export function setRule(editor: Section, id: string, key: 'visibleWhen' | 'disabledWhen', rule: VisibleRule | undefined): Section {
  return settle(editor, { ...editor, parameters: (editor.parameters ?? []).map(parameter => (parameter.id === id ? patched(parameter, { [key]: rule }) : parameter)) });
}

/** What is being dragged: a parameter row, or a group or subgroup heading. */
export type BuildDrag = { readonly kind: 'param'; readonly id: string } | { readonly kind: 'heading'; readonly key: string };

/** Where it is dropped: before a row, onto a row's X/Y/Z slot, a heading, a heading's switch slot, a tab, or the no-group slot. */
export type BuildTarget =
  | { readonly kind: 'row'; readonly id: string }
  | { readonly kind: 'join'; readonly id: string }
  | { readonly kind: 'heading'; readonly key: string }
  | { readonly kind: 'switch'; readonly key: string }
  | { readonly kind: 'tab'; readonly tab: string }
  | { readonly kind: 'ungrouped' };

/** The one edit a drop makes; the same section when the drop means nothing (a heading onto a row, a row onto itself). */
export function dropEdit(editor: Section, drag: BuildDrag, target: BuildTarget): Section {
  if (drag.kind === 'param') {
    const parameters = editor.parameters ?? [];
    switch (target.kind) {
      case 'row': {
        const at = parameters.find(parameter => parameter.id === target.id);
        return !at || at.id === drag.id ? editor : placeParameter(editor, drag.id, { group: at.group ?? '', subgroup: at.subgroup, before: at.id });
      }
      case 'join': return joinRow(editor, drag.id, target.id);
      case 'heading': return placeParameter(editor, drag.id, splitKey(target.key));
      case 'switch': return setFolderToggle(editor, target.key, drag.id);
      case 'tab': return setParameterTab(editor, drag.id, target.tab);
      case 'ungrouped': return placeParameter(editor, drag.id, { group: '' });
    }
  }
  if (drag.kind !== 'heading') return editor;
  if (target.kind === 'tab') return setHeadingTab(editor, drag.key, target.tab);
  if (target.kind !== 'heading' || target.key === drag.key) return editor;
  const from = splitKey(drag.key), to = splitKey(target.key);
  if (!from.subgroup) return to.group === from.group ? editor : placeGroup(editor, from.group, to.group);
  return placeSubgroup(editor, drag.key, to.group, to.subgroup);
}

/** A heading one place up or down among its siblings (groups, or the subgroups of one group). */
export function stepHeading(editor: Section, key: string, delta: -1 | 1): Section {
  const { group, subgroup } = splitKey(key);
  const keys = headingKeys(editor);
  if (!subgroup) {
    const groups = keys.filter(item => !item.includes('/')), index = groups.indexOf(group), other = groups[index + delta];
    if (index < 0 || !other) return editor;
    return delta < 0 ? placeGroup(editor, group, other) : placeGroup(editor, other, group);
  }
  const subs = keys.filter(item => item.startsWith(`${group}/`)).map(item => splitKey(item).subgroup!);
  const index = subs.indexOf(subgroup), other = subs[index + delta];
  if (index < 0 || !other) return editor;
  return delta < 0 ? placeSubgroup(editor, key, group, other) : placeSubgroup(editor, `${group}/${other}`, group, subgroup);
}

/** The comparisons the rule form offers. */
export const RULE_TESTS = ['equals', 'ne', 'gt', 'gte', 'lt', 'lte'] as const;
export type RuleTest = (typeof RULE_TESTS)[number];

/** One condition as the rule form edits it, or null when the rule is anything else (a list, `any`, `in`). */
export function simpleRule(rule: VisibleRule | undefined): { param: string; test: RuleTest; value: string } | null {
  if (!rule || Array.isArray(rule) || typeof rule !== 'object' || !('param' in rule)) return null;
  const keys = Object.keys(rule).filter(key => key !== 'param');
  const test = keys[0] as RuleTest;
  if (keys.length !== 1 || !RULE_TESTS.includes(test)) return null;
  return { param: rule.param, test, value: JSON.stringify((rule as Fields)[test]) };
}

/** The form's fields as a rule: the value is read as JSON (`false`, `2`, `"tilt"`), else as text. */
export function ruleFrom(param: string, test: RuleTest, text: string): VisibleRule {
  let value: unknown = text;
  try { value = JSON.parse(text); } catch { /* plain text */ }
  if (test !== 'equals' && test !== 'ne') value = Number(value);
  return { param, [test]: value } as VisibleRule;
}
