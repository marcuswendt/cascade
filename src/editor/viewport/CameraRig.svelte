<script lang="ts">
  /**
   * Live camera for a viewer whose node keeps its camera in parameters.
   *
   * Drag orbits, shift- or right-drag pans, alt-drag and the wheel dolly. Every
   * write goes through setStudioParameter with one history entry per gesture,
   * so a drag is one undo and the camera is graph state that both Studio and
   * Editor mode read. Views, bookmarks (1-9 recall, shift+1-9 save) and the
   * lock sit in a small bar; bookmarks and lock are local (viewMemory).
   * Nothing here knows any one node: the rig is found by prop names.
   */
  import { onMount } from 'svelte';
  import type { Node } from '@/nodes/Node';
  import { sharedContextStore } from '../dockview/renderer';
  import type { Vec3Tuple, ViewportRig } from '../../../packages/contracts/src/index.js';
  import { setStudioParameter } from '../StudioParameterController';
  import { holdPivot } from './frameCamera';
  import { pictureRect } from './pictureRect';
  import {
    bookmarkSlot, detectCameraRig, dollyChanges, orbitChanges, panChanges, readCamera,
    snapshotCamera, snapshotChanges, viewPresetChanges, VIEW_PRESETS,
    type CameraChange, type CameraRig, type ViewPreset,
  } from './paramCamera';
  import Hand from '@lucide/svelte/icons/hand';
  import Rotate3d from '@lucide/svelte/icons/rotate-3d';
  import ZoomIn from '@lucide/svelte/icons/zoom-in';
  import { TRACKPAD_MODES, trackpadReader, updateSettings, viewportSettings, wheelMove } from './viewportControls';
  import { bookmarkScope, bookmarksRevision, loadBookmarks, saveBookmarks, viewKey, type ViewBookmarks } from './viewMemory';

  export let node: Node | null;
  export let host: HTMLElement | undefined;
  /** A point to hold still while orbiting (Centre pivot), or null to turn about the origin. */
  export let pivot: Vec3Tuple | null = null;
  /** What the node's viewport hook says its camera props measure. */
  export let measures: ViewportRig | undefined = undefined;

  const PRESET_LABELS: Record<ViewPreset, string> = {
    home: 'Home', front: 'Front', perspective: '3/4', top: 'Top', side: 'Side',
  };
  const scope = bookmarkScope();

  /** The node with the camera: the one the hook's rig names, or the viewed one. Undo can rebuild nodes, so a gesture resolves it by id. */
  function live(): Node | null {
    const graph = $sharedContextStore?.graph;
    return (node && ((measures?.node && graph?.getNode?.(measures.node)) || graph?.getNode?.(node.id))) || node;
  }

  // Props arrive when a project node compiles and change under undo, outside
  // anything Svelte sees; a cheap tick re-reads them.
  let tick = 0;
  onMount(() => {
    const timer = setInterval(() => { tick += 1; }, 300);
    return () => clearInterval(timer);
  });

  $: target = tick >= 0 ? live() : null;
  $: rig = target ? detectCameraRig(target.parameters) : null;
  $: key = rig && target ? viewKey(scope, target.id, 'camera') : null;
  let bookmarks: ViewBookmarks = loadBookmarks(null);
  let loadedKey: string | null = null;
  let loadedRevision = 0;
  $: if (key !== loadedKey || $bookmarksRevision !== loadedRevision) { loadedKey = key; loadedRevision = $bookmarksRevision; bookmarks = loadBookmarks(key); }
  $: values = rig && target ? readCamera(rig, target.parameters) : {};

  let recorded = false;
  function recordOnce() {
    if (recorded) return;
    $sharedContextStore?.onRecordHistory?.();
    recorded = true;
  }

  function apply(changes: readonly CameraChange[], gesture = true): void {
    const current = live();
    if (!current || changes.length === 0) return;
    if (!gesture) recorded = false;
    for (const change of changes) setStudioParameter(current, change.name, change.value, recordOnce);
    if (!gesture) recorded = false;
    tick += 1;
  }

  function currentRig(): { rig: CameraRig; node: Node } | null {
    const current = live();
    const found = current ? detectCameraRig(current.parameters, measures) : null;
    return current && found ? { rig: found, node: current } : null;
  }

  function preset(which: ViewPreset) {
    const found = currentRig();
    if (!found || bookmarks.locked) return;
    const vals = readCamera(found.rig, found.node.parameters);
    if (which === 'home') pivot = null;
    apply(holdPivot(found.rig, vals, viewPresetChanges(found.rig, found.node.parameters, vals, which), pivot), false);
  }

  function store(next: ViewBookmarks) {
    bookmarks = next;
    saveBookmarks(key, next);
  }

  function saveSlot(slot: number) {
    const found = currentRig();
    if (!found) return;
    const slots = [...bookmarks.slots];
    slots[slot] = snapshotCamera(found.rig, readCamera(found.rig, found.node.parameters));
    store({ ...bookmarks, slots });
  }

  function recallSlot(slot: number) {
    const found = currentRig();
    const snapshot = bookmarks.slots[slot];
    if (!found || !snapshot || bookmarks.locked) return;
    apply(snapshotChanges(found.rig, snapshot), false);
  }

  function toggleLock() {
    store({ ...bookmarks, locked: !bookmarks.locked });
  }

  const SKIP = 'button, a, input, select, textarea, .output-switcher, .camera-rig-bar, .camera-nav, .viewport-tools-bar';

  onMount(() => {
    let mode: 'orbit' | 'pan' | 'dolly' | null = null;
    let last = { x: 0, y: 0 };
    const isPad = trackpadReader();
    let wheelTimer: ReturnType<typeof setTimeout> | undefined;

    const down = (e: PointerEvent) => {
      const el = e.target as HTMLElement | null, nav = el?.closest<HTMLElement>('[data-nav]')?.dataset.nav as typeof mode | undefined;
      if (!host || !currentRig() || (!nav && el?.closest(SKIP))) return;
      e.stopPropagation();
      e.preventDefault();
      if (bookmarks.locked) return;
      mode = nav ? nav : e.button === 2 || e.button === 1 || e.shiftKey ? 'pan' : e.altKey ? 'dolly' : 'orbit';
      last = { x: e.clientX, y: e.clientY };
      recorded = false;
      host.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (!mode || !host) return;
      e.stopPropagation();
      const found = currentRig();
      if (!found) return;
      const dx = e.clientX - last.x;
      const dy = e.clientY - last.y;
      last = { x: e.clientX, y: e.clientY };
      if (dx === 0 && dy === 0) return;
      const vals = readCamera(found.rig, found.node.parameters);
      apply(mode === 'pan' ? panChanges(found.rig, vals, dx, dy, pictureRect(host)?.height ?? host.clientHeight)
        : holdPivot(found.rig, vals, mode === 'orbit' ? orbitChanges(found.rig, vals, dx, dy) : dollyChanges(found.rig, vals, -dy / 20), pivot));
    };
    const up = (e: PointerEvent) => {
      if (!mode || !host) return;
      mode = null;
      recorded = false;
      if (host.hasPointerCapture(e.pointerId)) host.releasePointerCapture(e.pointerId);
    };
    const wheel = (e: WheelEvent) => {
      const found = currentRig();
      if (!found || (e.target as HTMLElement)?.closest(SKIP)) return;
      e.preventDefault();
      e.stopPropagation();
      if (bookmarks.locked) return;
      // A burst of wheel ticks is one gesture, so one undo.
      clearTimeout(wheelTimer);
      wheelTimer = setTimeout(() => { recorded = false; }, 350);
      const vals = readCamera(found.rig, found.node.parameters), by = wheelMove(isPad($viewportSettings.trackpad, e, performance.now()), e);
      apply(by.kind === 'dolly' ? holdPivot(found.rig, vals, dollyChanges(found.rig, vals, by.notches), pivot)
        : by.kind === 'pan' ? panChanges(found.rig, vals, by.dx, by.dy, pictureRect(host!)?.height ?? host!.clientHeight)
        : holdPivot(found.rig, vals, orbitChanges(found.rig, vals, by.dx, by.dy), pivot));
    };
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (!currentRig() || e.metaKey || e.ctrlKey || e.altKey) return;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      const slot = bookmarkSlot(e.code);
      if (slot === null) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) saveSlot(slot);
      else recallSlot(slot);
    };
    const menu = (e: MouseEvent) => { if (currentRig()) e.preventDefault(); };

    const el = host;
    if (!el) return;
    el.addEventListener('pointerdown', down, true);
    el.addEventListener('pointermove', move, true);
    el.addEventListener('pointerup', up, true);
    el.addEventListener('pointercancel', up, true);
    el.addEventListener('wheel', wheel, { capture: true, passive: false });
    el.addEventListener('keydown', key, true);
    el.addEventListener('contextmenu', menu, true);
    return () => {
      clearTimeout(wheelTimer);
      el.removeEventListener('pointerdown', down, true);
      el.removeEventListener('pointermove', move, true);
      el.removeEventListener('pointerup', up, true);
      el.removeEventListener('pointercancel', up, true);
      el.removeEventListener('wheel', wheel, true);
      el.removeEventListener('keydown', key, true);
      el.removeEventListener('contextmenu', menu, true);
    };
  });

  const fmt = (value: unknown) => typeof value === 'number' ? value.toFixed(1) : '';
</script>

{#if rig}
  <div class="camera-rig-bar" role="toolbar" aria-label="Viewer camera">
    {#each VIEW_PRESETS as which}
      <button disabled={bookmarks.locked} on:click={() => preset(which)} title={`${PRESET_LABELS[which]} view`}>{PRESET_LABELS[which]}</button>
    {/each}
    <span class="sep"></span>
    {#each bookmarks.slots as slot, i}
      <button
        class="slot"
        class:filled={!!slot}
        title={slot ? `Bookmark ${i + 1}: recall (${i + 1}), shift-click or shift+${i + 1} to overwrite` : `Empty: shift-click or shift+${i + 1} to save`}
        on:click={(e) => (e.shiftKey || !slot ? saveSlot(i) : recallSlot(i))}
      >{i + 1}</button>
    {/each}
    <span class="sep"></span>
    <button class:on={bookmarks.locked} on:click={toggleLock} title="Lock the camera: drag, wheel, views and bookmarks leave it alone">
      {bookmarks.locked ? 'Locked' : 'Lock'}
    </button>
    <button class:on={$viewportSettings.trackpad !== 'auto'} on:click={() => updateSettings({ trackpad: TRACKPAD_MODES[(TRACKPAD_MODES.indexOf($viewportSettings.trackpad) + 1) % TRACKPAD_MODES.length]! })}
      title="Trackpad. On: swipe orbits, shift-swipe pans, pinch dollies. Off: the wheel dollies. Auto tells them apart">Trackpad: {{ auto: 'Auto', on: 'On', off: 'Off' }[$viewportSettings.trackpad]}</button>
    <span class="readout">yaw {fmt(values.yaw)} pitch {fmt(values.pitch)}{values.distance !== undefined ? ` dist ${fmt(values.distance)}` : ''}</span>
  </div>
  <div class="camera-nav" role="group" aria-label="Drag to move the camera">
    <button data-nav="orbit" disabled={bookmarks.locked} aria-label="Drag to orbit" title="Drag to orbit"><Rotate3d size={15} /></button>
    <button data-nav="pan" disabled={bookmarks.locked} aria-label="Drag to pan" title="Drag to pan"><Hand size={15} /></button>
    <button data-nav="dolly" disabled={bookmarks.locked} aria-label="Drag up or down to dolly" title="Drag up or down to dolly"><ZoomIn size={15} /></button>
  </div>
{/if}

<style>
  .camera-rig-bar {
    position: absolute;
    top: 8px;
    right: 8px;
    max-width: calc(100% - 16px);
    z-index: 15;
    display: flex;
    flex-wrap: wrap;
    gap: 3px;
    align-items: center;
    padding: 3px 6px;
    border-radius: 4px;
    font-size: 11px;
    color: var(--text-tertiary);
    background: var(--surface-panel);
  }
  .camera-nav { position: absolute; right: 8px; bottom: 8px; z-index: 15; display: flex; gap: 2px; border-radius: 4px; background: var(--surface-panel); }
  .camera-nav button { display: grid; place-items: center; width: 26px; height: 26px; padding: 0; cursor: grab; touch-action: none; }
  .camera-nav button:active { cursor: grabbing; color: var(--accent); }
  @media (pointer: coarse) { .camera-nav button { width: 44px; height: 44px; } }
  button {
    font: inherit;
    color: var(--text-secondary);
    background: transparent;
    border: 1px solid transparent;
    border-radius: 3px;
    padding: 1px 5px;
    cursor: pointer;
  }
  button:hover:not(:disabled) { border-color: var(--border-subtle); color: var(--text-primary); }
  button:disabled { opacity: 0.4; cursor: default; }
  .slot { min-width: 18px; padding: 1px 3px; color: var(--text-subtle); }
  .slot.filled { color: var(--text-primary); background: var(--surface-panel-alt); }
  .on { color: var(--accent); border-color: var(--accent); }
  .sep { width: 1px; height: 12px; background: var(--border-subtle); margin: 0 3px; }
  .readout { margin-left: 4px; font-variant-numeric: tabular-nums; white-space: nowrap; }
</style>
