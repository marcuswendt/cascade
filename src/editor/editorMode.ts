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
import type { EditorDeclaration } from '../../packages/contracts/src/index.js';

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
  /** Height its group opens at, in px, below the dock's usual minimum. */
  readonly height?: number;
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
 * under the viewer only when something is keyed, or the graph declares
 * `playback`: then just its transport and ruler.
 */
export function editorLayoutPlan(
  groups: readonly DockGroupSummary[],
  options: Readonly<{ hasKeyframes: boolean; playback?: boolean; projectPanel?: string; viewerId?: string; narrow?: boolean }>,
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
  if (options.hasKeyframes || options.playback) {
    add.push({ id: EDITOR_TIMELINE_ID, type: 'timeline', title: 'Timeline', position: 'below', referencePanel: viewer, ...(options.hasKeyframes ? {} : { height: 55 }) });
  }
  return { hide, add, viewer };
}

/** The output Editor mode's viewer shows: the one marked `view`, else the first. */
export function editorViewOutput(editor: EditorDeclaration | undefined) {
  return editor?.outputs?.find(output => output.view) ?? editor?.outputs?.[0];
}

/** The preset last applied and the stored version last opened or saved: part of a handed-over session. */
export const editorActive = writable<{ preset?: string; version?: string }>({});

/** The `editor.objects` entry picked in Editor mode (a viewer may frame its node), or null. */
export const editorSelection = writable<string | null>(null);
