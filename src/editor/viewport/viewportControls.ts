import { writable } from 'svelte/store';
import type { EditorDeclaration } from '../../../packages/contracts/src/index.js';
import type { Node } from '@/nodes/Node';
import { eventShortcutKey, findShortcut } from '../publishedRows';
import { setStudioParameter } from '../StudioParameterController';
import { readGate } from './cropGate';
import type { HandleTool, HandleWrite } from './transformHandles';

/** Viewer tools that are not geometry: keys, settings and the undo rule. */
export type OverlayMode = 'off' | 'moving' | 'always';
export const OVERLAY_MODES: readonly OverlayMode[] = ['off', 'moving', 'always'];

export interface ViewportSettings {
  readonly overlay: OverlayMode;
  readonly wireOnly: boolean;
  readonly grid: boolean;
  readonly axes: boolean;
  readonly tool: HandleTool;
  /** The crop gate as `w:h`, or null for none. */
  readonly gate: string | null;
  /** Camera values and navigation hints over the picture. */
  readonly hud: boolean;
  readonly trackpad: TrackpadMode;
  /** Fill the panel (overscan, with the frame as a gate) or show the frame as it renders; null is Fill in Editor mode only. */
  readonly fill: boolean | null;
}

/** Whether wheel events are a trackpad's; `auto` tells from the events. */
export type TrackpadMode = 'auto' | 'on' | 'off';
export const TRACKPAD_MODES: readonly TrackpadMode[] = ['auto', 'on', 'off'];

/**
 * Says whether a wheel event is a trackpad's. No browser reports the device, so
 * in Auto a mouse is what sends line steps, or large whole vertical steps with
 * nothing sideways. Events under 200 ms apart are one gesture of one kind, so a
 * fast swipe does not turn into a wheel halfway.
 */
export function trackpadReader() {
  let at = -Infinity, pad = false;
  return (mode: TrackpadMode, e: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode'>, now: number): boolean => {
    if (mode !== 'auto') return mode === 'on';
    if (e.deltaMode === 1) return false;
    if (now - at >= 200) pad = e.deltaX !== 0 || !Number.isInteger(e.deltaY) || Math.abs(e.deltaY) < 50;
    at = now;
    return pad;
  };
}

/** What a wheel event does to the camera: a turn or pan in pixels, or a dolly in notches. A browser sends a pinch as ctrl+wheel. */
export function wheelMove(pad: boolean, e: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'ctrlKey' | 'shiftKey'>): { kind: 'orbit' | 'pan'; dx: number; dy: number } | { kind: 'dolly'; notches: number } {
  if (!pad) return { kind: 'dolly', notches: -e.deltaY / 100 };
  if (e.ctrlKey) return { kind: 'dolly', notches: -e.deltaY / 10 };
  return { kind: e.shiftKey ? 'pan' : 'orbit', dx: -e.deltaX, dy: -e.deltaY };
}

const SETTINGS_KEY = 'cascade.viewport.tools.v1';
const DEFAULTS: ViewportSettings = { overlay: 'moving', wireOnly: false, grid: true, axes: true, tool: 'move', gate: null, hud: false, trackpad: 'auto', fill: null };

export function readSettings(text: string | null): ViewportSettings {
  let stored: Partial<ViewportSettings> = {};
  try { stored = (JSON.parse(text ?? '{}') ?? {}) as Partial<ViewportSettings>; } catch { /* unreadable: defaults */ }
  const flag = (name: 'wireOnly' | 'grid' | 'axes') => (typeof stored[name] === 'boolean' ? stored[name] : DEFAULTS[name]);
  return {
    overlay: OVERLAY_MODES.includes(stored.overlay!) ? stored.overlay! : DEFAULTS.overlay,
    wireOnly: flag('wireOnly'), grid: flag('grid'), axes: flag('axes'),
    tool: (['move', 'rotate', 'scale', 'off'] as const).includes(stored.tool!) ? stored.tool! : DEFAULTS.tool,
    gate: readGate(stored.gate), hud: stored.hud === true,
    trackpad: TRACKPAD_MODES.includes(stored.trackpad!) ? stored.trackpad! : DEFAULTS.trackpad,
    fill: typeof stored.fill === 'boolean' ? stored.fill : DEFAULTS.fill,
  };
}

const storage = (): Storage | null => { try { return globalThis.localStorage ?? null; } catch { return null; } };

/** A way of looking, so local to the browser and shared by every Viewer, like the camera bookmarks. */
export const viewportSettings = writable<ViewportSettings>(readSettings(storage()?.getItem(SETTINGS_KEY) ?? null));
export function updateSettings(change: Partial<ViewportSettings>): void {
  viewportSettings.update((current) => {
    const next = { ...current, ...change };
    try { storage()?.setItem(SETTINGS_KEY, JSON.stringify(next)); } catch { /* full or blocked: lasts the session */ }
    return next;
  });
}

export type ViewportAction = 'overlay' | 'move' | 'rotate' | 'scale' | 'off' | 'frame' | 'pivot' | 'hud' | 'deselect';
const KEYS: Readonly<Record<string, ViewportAction>> = {
  w: 'overlay', t: 'move', r: 'rotate', e: 'scale', q: 'off', f: 'frame', g: 'pivot', i: 'hud', escape: 'deselect',
};
const TEXT_FIELD = 'input, textarea, select, [contenteditable="true"]';

/** What a key does in the Viewer. Nothing in a text field, with a modifier, or when the graph's own shortcut has the key. */
export function viewportAction(event: KeyboardEvent, editor: EditorDeclaration | undefined): ViewportAction | null {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return null;
  if ((event.target as Element | null)?.closest?.(TEXT_FIELD)) return null;
  if (findShortcut(editor, eventShortcutKey(event))) return null;
  return KEYS[event.key.toLowerCase()] ?? null;
}

const same = (a: unknown, b: unknown) => Object.is(a, b) || (typeof a === 'object' && a !== null && JSON.stringify(a) === JSON.stringify(b));

/** The values a drag's writes will replace, each with its node: what Escape writes back. */
export const valuesBefore = (node: (id?: string) => Node | null, writes: readonly HandleWrite[]): HandleWrite[] => writes.flatMap((write) => {
  const parameter = node(write.node)?.parameters.find(candidate => candidate.name === write.name);
  return parameter ? [{ ...write, value: parameter.value }] : [];
});

/**
 * Parameter writes that undo together. History is recorded once, just before
 * the first write that changes something, so a press that moves nothing leaves
 * no entry, however many nodes the writes go to. `node` is asked each time,
 * because undo rebuilds nodes; without an id it gives the viewed one.
 */
export function parameterGesture(node: (id?: string) => Node | null, record: () => void): (writes: ReadonlyArray<{ node?: string; name: string; value: unknown }>) => boolean {
  let recorded = false;
  const once = () => { if (!recorded) { recorded = true; record(); } };
  return (writes) => {
    const changed = writes.flatMap(({ node: id, name, value }) => {
      const target = node(id), parameter = target?.parameters.find(candidate => candidate.name === name);
      return parameter && !same(parameter.value, value) ? [{ target, name, value }] : [];
    });
    for (const { target, name, value } of changed) setStudioParameter(target, name, value, once);
    return changed.length > 0;
  };
}
