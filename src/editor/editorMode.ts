/**
 * Editor mode: the same Studio with the graph, code and node panels put away.
 *
 * Nothing here owns graph state. The mode only decides which dock groups are
 * visible and which extra panels sit beside the viewer, so values, undo,
 * selection, the timeline and the viewer camera survive a switch because the
 * stores and the mounted panels are the same ones (plan v3, step 1).
 *
 * Hiding rather than replacing the layout is the point: dockview keeps a
 * hidden group's panels mounted, where `fromJSON` would rebuild every one.
 */
import { writable } from 'svelte/store';
import { isVisible } from '@cascade/runtime/editor';
import { liveEffectiveValues } from './inheritedRows';
import { normalizeShortcutKey } from '../../packages/contracts/src/index.js';
import type {
  EditorDeclaration, EditorObject, EditorPanelDeclaration, EditorPreset, EditorShortcut, EditorTheme, PublishedParameter,
} from '../../packages/contracts/src/index.js';

export type StudioMode = 'studio' | 'editor';

export const studioMode = writable<StudioMode>('studio');

/** `?mode=editor` opens Studio in Editor mode; anything else is Studio. */
export function modeFromSearch(search: string): StudioMode {
  return new URLSearchParams(search).get('mode') === 'editor' ? 'editor' : 'studio';
}

/** The same URL with the mode written into it, so a reload keeps the mode. */
export function urlWithMode(href: string, mode: StudioMode): string {
  const url = new URL(href);
  if (mode === 'editor') url.searchParams.set('mode', 'editor');
  else url.searchParams.delete('mode');
  return url.toString();
}

export const EDITOR_PANEL_ID = 'editor-main';
export const EDITOR_TIMELINE_ID = 'timeline-editor';
const VIEWER_PANEL_ID = 'viewer-main';

export interface DockGroupSummary {
  readonly id: string;
  readonly panelIds: readonly string[];
}

export interface PanelToAdd {
  readonly id: string;
  readonly type: string;
  readonly title: string;
  readonly position: 'right' | 'below' | 'within';
  readonly referencePanel: string;
  readonly params?: Record<string, unknown>;
  /** Width its group opens at, in px; the dock sash still resizes it. */
  readonly width?: number;
}

export interface EditorLayoutPlan {
  /** Groups to hide on entry and show again on exit. */
  readonly hide: readonly string[];
  /** Panels Editor mode adds; exit removes exactly these. */
  readonly add: readonly PanelToAdd[];
  /** The viewer to bring forward in its group. */
  readonly viewer: string;
}

/**
 * Which groups Editor mode hides and which panels it adds. Only the group
 * holding the viewer stays; the published parameters go to its right, the
 * graph's project panel (if any) shares that column, and a timeline goes
 * under the viewer only when something is keyed.
 */
export function editorLayoutPlan(
  groups: readonly DockGroupSummary[],
  options: Readonly<{ hasKeyframes: boolean; projectPanel?: string; viewerId?: string; narrow?: boolean }>,
): EditorLayoutPlan {
  const viewer = options.viewerId
    ?? groups.flatMap(group => group.panelIds).find(id => id === VIEWER_PANEL_ID || id.startsWith('viewer'))
    ?? VIEWER_PANEL_ID;
  const hide = groups.filter(group => !group.panelIds.includes(viewer)).map(group => group.id);
  const add: PanelToAdd[] = [{ id: EDITOR_PANEL_ID, type: 'editor', title: 'Editor', position: options.narrow ? 'below' : 'right', referencePanel: viewer, width: 360 }];
  if (options.projectPanel) {
    add.push({
      id: `project:${options.projectPanel}:editor`, type: `project:${options.projectPanel}`, title: options.projectPanel,
      position: 'below', referencePanel: EDITOR_PANEL_ID, params: { projectPanelName: options.projectPanel },
    });
  }
  if (options.hasKeyframes) {
    add.push({ id: EDITOR_TIMELINE_ID, type: 'timeline', title: 'Timeline', position: 'below', referencePanel: viewer });
  }
  return { hide, add, viewer };
}

/**
 * The project panel an `editor.panel` names. Studio's panel host loads
 * `panels/<name>/index.ts`, so only a module there can be shown in Studio.
 */
export function editorProjectPanel(panel: EditorPanelDeclaration | undefined): string | undefined {
  const match = panel?.module.replace(/^\.\//, '').match(/^panels\/([^/]+)(?:\/index\.(?:ts|js|svelte))?$/);
  return match?.[1];
}

/** The output Editor mode's viewer shows: the one marked `view`, else the first. */
export function editorViewOutput(editor: EditorDeclaration | undefined) {
  return editor?.outputs?.find(output => output.view) ?? editor?.outputs?.[0];
}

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
function liveParameter(graph: ParameterSource | null | undefined, published: PublishedParameter): LiveParameter | null {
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

/** Each published parameter's current value by published id, blanks as they are (see inheritedRows.ts). */
export function publishedValues(graph: ParameterSource | null | undefined, editor: EditorDeclaration | undefined): Record<string, unknown> {
  return Object.fromEntries((editor?.parameters ?? []).map(published => [published.id, liveParameter(graph, published)?.value]));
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

/** The preset last applied and the stored version last opened or saved: part of a handed-over session. */
export const editorActive = writable<{ preset?: string; version?: string }>({});

/** The `editor.objects` entry picked in Editor mode (a viewer may frame its node), or null. */
export const editorSelection = writable<string | null>(null);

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
    '--editor-accent': theme?.accent, '--bg-panel': theme?.background, '--text-secondary': theme?.text,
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
