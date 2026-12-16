/** What Editor mode's rows show and write: published parameters, presets and shortcuts. Apart from editorMode.ts, which every Studio page loads first. */
import { isVisible } from '@cascade/runtime/editor';
import { isDriven, liveEffectiveValues } from './inheritedRows';
import { editorTabs, inTab, isNumberControl, listCounts, normalizeShortcutKey, ruleHolds } from '../../packages/contracts/src/index.js';
import type {
  EditorDeclaration, EditorObject, EditorPreset, EditorShortcut, EditorTheme, PublishedParameter, VisibleRule,
} from '../../packages/contracts/src/index.js';

export interface PublishedGroup {
  readonly name: string;
  readonly parameters: readonly PublishedParameter[];
}

/**
 * Published parameters in display order: groups as `editor.groups` lists
 * them, then unlisted groups in first-use order, ungrouped last; within a
 * group by `order`, then declaration order.
 */
export function publishedParameterGroups(editor: EditorDeclaration | undefined): PublishedGroup[] {
  const parameters = (editor?.parameters ?? []).map((parameter, index) => ({ parameter, index }));
  const names = [...(editor?.groups ?? [])];
  for (const { parameter } of parameters) {
    const name = parameter.group ?? '';
    if (!names.includes(name)) names.push(name);
  }
  const ungrouped = names.indexOf('');
  if (ungrouped >= 0) names.push(...names.splice(ungrouped, 1));
  return names
    .map(name => ({
      name,
      parameters: parameters
        .filter(({ parameter }) => (parameter.group ?? '') === name)
        .sort((a, b) => (a.parameter.order ?? Infinity) - (b.parameter.order ?? Infinity) || a.index - b.index)
        .map(({ parameter }) => parameter),
    }))
    .filter(group => group.parameters.length > 0);
}

/** The graph as the Editor panel reads it: nodes by id, each with its parameters. */
export interface ParameterSource {
  getNode(id: string): { id: string; parameters: readonly { name: string }[] } | null | undefined;
}

export interface PublishedRow<N = unknown, P = unknown> {
  readonly published: PublishedParameter;
  /** Null when the published node or parameter is not in this graph. */
  readonly node: N | null;
  readonly parameter: P | null;
}

type Choice = { value: unknown; label: string; group?: string };
type LiveParameter = { name: string; value?: unknown; options?: { choices?: Choice[] } };

/** The live parameter a published one sets, or null when the graph lacks it. */
function liveParameter(graph: ParameterSource | null | undefined, published: Readonly<{ node: string; prop: string }>): LiveParameter | null {
  return graph?.getNode(published.node)?.parameters.find(candidate => candidate.name === published.prop) ?? null;
}

/** Each published parameter resolved to the live node and parameter it sets. */
export function publishedRows<S extends ParameterSource>(
  graph: S | null | undefined,
  groups: readonly PublishedGroup[],
): { name: string; rows: PublishedRow<NonNullable<ReturnType<S['getNode']>>, any>[] }[] {
  return groups.map(group => ({
    name: group.name,
    rows: group.parameters.map(published => {
      const parameter = liveParameter(graph, published);
      return { published, node: parameter ? graph?.getNode(published.node) as any : null, parameter };
    }),
  }));
}

/** Each published parameter's current value by published id, blanks as they are (see inheritedRows.ts), and each list's item count by list id. */
export function publishedValues(graph: ParameterSource | null | undefined, editor: EditorDeclaration | undefined): Record<string, unknown> {
  return {
    ...listCounts(editor?.lists, list => liveParameter(graph, list)?.value),
    ...Object.fromEntries((editor?.parameters ?? []).map(published => [published.id, liveParameter(graph, published)?.value])),
  };
}

/** A published `options` list as select choices (a bare value is its own label); undefined when it lists none. */
export function publishedChoices(parameter: PublishedParameter): Choice[] | undefined {
  const options = parameter.options as readonly unknown[] | undefined;
  return options?.length ? options.map(option => (option !== null && typeof option === 'object' ? option as Choice : { value: option, label: String(option) })) : undefined;
}

/** Groups narrowed to the parameters `keep` accepts; groups left empty go. */
function narrowGroups(groups: readonly PublishedGroup[], keep: (parameter: PublishedParameter) => boolean): PublishedGroup[] {
  return groups.map(group => ({ name: group.name, parameters: group.parameters.filter(keep) })).filter(group => group.parameters.length > 0);
}

/** The groups without the parameters whose `visibleWhen` fails at these values (by published id). */
export function visibleGroups(groups: readonly PublishedGroup[], values: Readonly<Record<string, unknown>>): PublishedGroup[] {
  return narrowGroups(groups, parameter => isVisible(parameter, values));
}

/**
 * What applying a preset writes: the values it names, by published id, for
 * parameters this graph still has. A preset naming an unknown id changes
 * nothing rather than failing.
 */
export function presetChanges(
  graph: ParameterSource,
  editor: EditorDeclaration | undefined,
  preset: EditorPreset,
): { node: string; prop: string; value: unknown }[] {
  return (editor?.parameters ?? [])
    .filter(parameter => Object.prototype.hasOwnProperty.call(preset.values, parameter.id))
    .filter(parameter => graph.getNode(parameter.node)?.parameters.some(candidate => candidate.name === parameter.prop))
    .map(parameter => ({ node: parameter.node, prop: parameter.prop, value: preset.values[parameter.id] }));
}

/** The tabs these groups have rows under, in tab order: all of them, or a picked object's. Empty when the editor names no tab. */
export function tabsWithRows(groups: readonly PublishedGroup[], editor: EditorDeclaration | undefined): string[] {
  const tabs = editorTabs(editor);
  return tabs.filter(tab => groups.some(group => group.parameters.some(parameter => inTab(editor, parameter, tab, tabs))));
}

/** The groups narrowed to one tab's parameters; all of them when the editor names no tab. */
export function groupsForTab(groups: readonly PublishedGroup[], editor: EditorDeclaration | undefined, tab: string | undefined): PublishedGroup[] {
  const tabs = editorTabs(editor);
  return !tabs.length || tab === undefined ? [...groups] : narrowGroups(groups, parameter => inTab(editor, parameter, tab, tabs));
}

/** The groups without the bool parameters a folder's header switch stands for; a number switch keeps its row (its amount). */
export function withoutSwitchRows(groups: readonly PublishedGroup[], editor: EditorDeclaration | undefined, values: Readonly<Record<string, unknown>>): PublishedGroup[] {
  const switches = new Set((editor?.folders ?? []).map(folder => folder?.toggle));
  return narrowGroups(groups, parameter => !(switches.has(parameter.id) && (parameter.control === 'bool' || typeof values[parameter.id] === 'boolean')));
}

/**
 * Whether rows sharing a `row` name can be drawn as one line: each a plain
 * number on the graph. One with an expression, keys or `inherits` needs its
 * own row's gestures, so the line falls back to ordinary rows.
 */
export function sharesLine(rows: readonly PublishedRow<any, any>[]): boolean {
  return rows.every(row => row.node && row.parameter && !row.published.inherits && typeof row.parameter.value === 'number'
    && (!row.published.control || isNumberControl(row.published.control)) && !isDriven(row.node.props?.[row.published.prop]));
}

/** The objects or fixed entries whose `visibleWhen` holds at these values (by published id). */
export function visibleEntries<E extends { readonly visibleWhen?: VisibleRule }>(entries: readonly E[] | undefined, values: Readonly<Record<string, unknown>>): E[] {
  return (entries ?? []).filter(entry => ruleHolds(entry.visibleWhen, values));
}

/** The groups narrowed to a picked object's parameters; everything when none is picked or it names none. */
export function groupsForObject(groups: readonly PublishedGroup[], object: EditorObject | undefined): PublishedGroup[] {
  if (!object?.parameters?.length) return [...groups];
  const keep = new Set(object.parameters);
  return narrowGroups(groups, parameter => keep.has(parameter.id));
}

/** The keyboard event as `normalizeShortcutKey` spells a binding (⌘ and Ctrl are both `Mod`). */
export function eventShortcutKey(event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>): string {
  const parts = [event.altKey && 'Alt', (event.metaKey || event.ctrlKey) && 'Mod', event.shiftKey && 'Shift'].filter(Boolean) as string[];
  return normalizeShortcutKey([...parts, event.key].join('+'));
}

export function findShortcut(editor: EditorDeclaration | undefined, key: string): EditorShortcut | undefined {
  return editor?.shortcuts?.find(shortcut => normalizeShortcutKey(shortcut.key) === key);
}

/**
 * What a shortcut writes. A preset shortcut writes the preset; a parameter
 * shortcut sets a value, steps a number (clamped to the published range),
 * flips a bool or cycles a select through its choices (published options,
 * else the prop's), wrapping. A blank `inherits` parameter starts from the value
 * it inherits. An unknown preset or parameter changes nothing.
 */
export function shortcutChanges(
  graph: ParameterSource,
  editor: EditorDeclaration | undefined,
  shortcut: EditorShortcut,
): { node: string; prop: string; value: unknown }[] {
  if (shortcut.preset !== undefined) {
    const preset = editor?.presets?.find(candidate => candidate.id === shortcut.preset);
    return preset ? presetChanges(graph, editor, preset) : [];
  }
  const published = editor?.parameters?.find(parameter => parameter.id === shortcut.param);
  const parameter = published && liveParameter(graph, published);
  if (!published || !parameter) return [];
  const current = published.inherits ? liveEffectiveValues(graph, editor, publishedValues(graph, editor))[published.id] : parameter.value;
  let value: unknown = shortcut.set;
  if (shortcut.toggle) value = !current;
  else if (shortcut.cycle !== undefined) {
    const values = (publishedChoices(published) ?? parameter.options?.choices ?? []).map(choice => choice.value);
    const at = values.findIndex(candidate => Object.is(candidate, current)), n = values.length;
    value = n ? values[((Math.max(at, shortcut.cycle > 0 ? -1 : 0) + shortcut.cycle) % n + n) % n] : undefined;
  } else if (shortcut.step !== undefined) {
    if (typeof current !== 'number') return [];
    value = Math.min(published.max ?? Infinity, Math.max(published.min ?? -Infinity, current + shortcut.step));
  }
  return value === undefined ? [] : [{ node: published.node, prop: published.prop, value }];
}

/** `editor.theme` as CSS custom properties on the Editor panel; validation keeps the values plain. */
export function themeStyle(theme: EditorTheme | undefined): string {
  const vars: Record<string, string | undefined> = {
    '--editor-accent': theme?.accent, '--accent': theme?.accent, '--accent-hover': theme?.accent, '--bg-panel': theme?.background, '--text-secondary': theme?.text,
    '--text-tertiary': theme?.muted, '--text-muted': theme?.muted, '--text-disabled': theme?.muted,
    '--border-subtle': theme?.border, '--border-faint': theme?.border, 'font-family': theme?.font,
  };
  return Object.entries(vars).filter(([, value]) => value).map(([name, value]) => `${name}: ${value}`).join('; ');
}

/** Range a published parameter narrows its prop to; unset fields keep the prop's. */
export function publishedRange(
  parameter: PublishedParameter,
  prop: Readonly<{ min?: number; max?: number; step?: number }>,
): { min?: number; max?: number; step?: number } {
  return {
    min: parameter.min ?? prop.min,
    max: parameter.max ?? prop.max,
    step: parameter.step ?? prop.step,
  };
}
