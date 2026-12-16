<script lang="ts">
  /**
   * Overlay, selection and transform handles for a node whose module exports a
   * `viewport` hook (doc/VIEWPORT_HOOK.md). Loaded by ViewerPanel when the first
   * such node appears.
   *
   * Drawn on a canvas over the panel, lined up with the picture's own rectangle
   * each frame, so it follows any preview size, zoom or pan of the Viewer.
   * Pointer events are read on window in the capture phase: a press on a handle
   * never reaches CameraRig, and a press that barely moves is a click.
   */
  import { onMount } from 'svelte';
  import type { EditorDeclaration, Vec3Tuple, ViewportRig } from '../../../packages/contracts/src/index.js';
  import type { Graph } from '@/nodes/Graph';
  import type { Node } from '@/nodes/Node';
  import { viewportHookOf } from '@/nodes/viewportHooks';
  import { sharedContextStore } from '../dockview/renderer';
  import { studioMode } from '../editorMode';
  import { editorSelection } from '../stores/editorSelection';
  import CropTools from './CropTools.svelte';
  import { paintGate } from './cropGate';
  import { centerChanges, frameChanges } from './frameCamera';
  import { paintHandles, paintOverlay } from './overlayPaint';
  import { hookSources, type HookSources } from './hookInputs';
  import { drawOverlay, evaluateHook, focusBall, pickObject, selectedObject, type OverlayView } from './overlayScene';
  import { detectCameraRig, readCamera } from './paramCamera';
  import { pictureRect } from './pictureRect';
  import { createRefiner } from './refine';
  import { beginHandleDrag, handleNode, handleParts, hitHandle, toolsOf, writesOf, type HandlePart, type HandleTool, type HandleWrite } from './transformHandles';
  import { OVERLAY_MODES, parameterGesture, updateSettings, valuesBefore, viewportAction, viewportSettings, type OverlayMode, type ViewportAction } from './viewportControls';
  import { bookmarkScope, loadBookmarks, viewKey } from './viewMemory';

  export let node: Node | null;
  export let host: HTMLElement;
  /** The point orbits hold still, shared with CameraRig. */
  export let pivot: Vec3Tuple | null = null;
  /** What the hook says the camera props measure, for CameraRig's drags. */
  export let measures: ViewportRig | undefined = undefined;
  $: measures = overlay?.scene.rig;

  const MODE_LABELS: Record<OverlayMode, string> = { off: 'Off', moving: 'While moving', always: 'Always' };
  const TOOLS: ReadonlyArray<{ tool: HandleTool; label: string; title: string }> = [
    { tool: 'move', label: 'Move', title: 'Move handles (T)' }, { tool: 'rotate', label: 'Rotate', title: 'Rotate handles (R)' },
    { tool: 'scale', label: 'Scale', title: 'Scale handles (E)' }, { tool: 'off', label: 'None', title: 'Hide the handles (Q)' },
  ];
  const SKIP = 'button, a, input, select, textarea, .output-switcher, .camera-rig-bar, .camera-nav, .viewport-tools-bar';
  /** Pixels a press may wander and still be a click. */
  const CLICK = 4;

  let canvas: HTMLCanvasElement;
  let overlay: OverlayView | null = null;

  /** Undo rebuilds nodes, so the live one is looked up by id every time. */
  const live = (): Node | null => (node && $sharedContextStore?.graph?.getNode?.(node.id)) || node;

  /** A live node by id; without one, the viewed node. */
  const named = (id?: string): Node | null => (id === undefined || id === node?.id ? live() : $sharedContextStore?.graph?.getNode?.(id) ?? null);

  /** Nodes upstream, while the hook reads them. Set only when the wiring changes, so Svelte is not woken each frame. */
  let upstreamIds: ReadonlySet<string> | null = null;
  $: selectedId = node && $editorSelection && ($editorSelection.nodeId === node.id || upstreamIds?.has($editorSelection.nodeId)) ? $editorSelection.itemId : null;
  $: selected = selectedId === null ? null : selectedObject(overlay, node?.id, $editorSelection);
  $: cameraId = overlay?.scene.rig?.node ?? node?.id;
  $: tools = toolsOf(selected);
  $: canFrame = !!overlay && (!!overlay.scene.frame || (!overlay.scene.camera && !!detectCameraRig(named(cameraId)?.parameters ?? [])));

  const cameraOf = (target: Node | null) => { const rig = target && detectCameraRig(target.parameters); return rig ? readCamera(rig, target.parameters) : null; };
  $: camera = overlay && cameraOf(named(cameraId));

  let pivotNode: string | undefined;
  $: if (node?.id !== pivotNode) { pivotNode = node?.id; pivot = null; }

  let rect: ReturnType<typeof pictureRect> = null;
  let parts: HandlePart[] = [];
  let hot: HandlePart['axis'] | undefined;
  let press: { id: number; x: number; y: number } | null = null;
  let drag: { id: number; write: ReturnType<typeof parameterGesture>; update: (x: number, y: number) => HandleWrite[]; before: HandleWrite[] } | null = null;
  let hovered = false;

  const gesture = () => parameterGesture(named, () => $sharedContextStore?.onRecordHistory?.());
  const locked = () => loadBookmarks(viewKey(bookmarkScope(), cameraId,'camera')).locked;

  function act(action: ViewportAction): boolean {
    if (action === 'overlay') {
      updateSettings({ overlay: OVERLAY_MODES[(OVERLAY_MODES.indexOf($viewportSettings.overlay) + 1) % OVERLAY_MODES.length]! });
    } else if (action === 'deselect') {
      if (drag) { drag.write(drag.before); drag = null; return true; }
      if (!selectedId) return false;
      editorSelection.set(null);
    } else if (action === 'hud') updateSettings({ hud: !$viewportSettings.hud });
    else if (action === 'frame' || action === 'pivot') aim(action);
    else updateSettings({ tool: action });
    return true;
  }

  function aim(action: 'frame' | 'pivot') {
    const target = named(cameraId), ball = overlay && focusBall(overlay, selected?.id ?? null);
    if (!target || !overlay || !ball || locked()) return;
    if (action === 'frame' && overlay.scene.frame) {
      gesture()(writesOf(overlay.scene.frame(ball, overlay.aspect), cameraId));
      return;
    }
    const rig = overlay.scene.camera ? null : detectCameraRig(target.parameters, overlay.scene.rig);
    if (!rig) return;
    const values = readCamera(rig, target.parameters);
    gesture()(writesOf(action === 'frame' ? frameChanges(rig, values, ball, overlay.aspect) : centerChanges(rig, values, ball.center), cameraId));
    if (action === 'pivot') pivot = ball.center;
  }

  const reported = new WeakSet<object>();

  onMount(() => {
    const ctx = canvas.getContext('2d')!;
    let request = 0, drawn = '', camera = '', movingUntil = 0, evaluated: unknown[] = [], stale = false;
    /** The node whose hook last read what is upstream, and how that was wired. */
    let reader: string | undefined, wiring: string | undefined;
    const refiner = createRefiner();
    const unwatchMode = studioMode.subscribe(() => refiner.stop());
    let watched: Graph | undefined, unwatch: (() => void) | undefined;

    /** Run the hook again only when something it reads changed. */
    function refresh(target: Node | null, aspect: number) {
      const hook = viewportHookOf(target);
      let upstream: HookSources | null = target && target.id === reader ? hookSources(target) : null;
      if (upstream?.structure !== wiring) { wiring = upstream?.structure; upstreamIds = upstream?.ids ?? null; }
      // What picks the picture and the selection comes first; the prop values after it are what an edit changes.
      const inputs = [hook, target?.id, wiring, selectedId, Math.round(aspect * 1e4), ...(target?.parameters.map(p => p.value) ?? []), ...(upstream?.values ?? [])];
      const differs = (value: unknown, i: number) => !Object.is(value, evaluated[i]);
      if (inputs.length === evaluated.length && !inputs.some(differs)) return false;
      const edited = inputs.length === evaluated.length && !differs(target?.id, 1) && !differs(wiring, 2) && inputs.some((value, i) => i > 4 && differs(value, i));
      stale = true;
      evaluated = inputs;
      let next: OverlayView | null = null;
      if (hook && target) {
        // Noted even when the hook then returns null or throws, so wiring its missing input wakes it.
        const read = () => { reader = target.id; return upstream ??= hookSources(target); };
        const cameraNode = reader === target.id ? overlay?.scene.rig?.node : undefined;
        reader = undefined;
        try {
          next = evaluateHook(hook, target.id, target.parameters, aspect, selectedId, {
            inputs: () => read().inputs, params: id => (read().ids.has(id) ? named(id)?.parameters : undefined), ...(cameraNode === undefined ? {} : { cameraNode }),
          });
        } catch (error) {
          if (!reported.has(hook)) { reported.add(hook); console.warn(`The viewport hook of ${target.id} failed:`, error); }
        }
      }
      overlay = next;
      return edited;
    }

    /** Runs each frame, and as an edit marks the node stale: before the Viewer cooks it, so a gesture never starts with a full cook. */
    function sense() {
      const now = performance.now(), target = live();
      const edited = refresh(rect ? target : null, rect?.aspect ?? 1);
      const nextCamera = overlay ? JSON.stringify([target?.id, overlay.camera]) : '';
      const turned = !!camera && !!nextCamera && nextCamera !== camera;
      if (turned) movingUntil = now + 500;
      camera = nextCamera;
      const rule = overlay?.scene.refine;
      refiner.step(overlay ? named(rule?.node) : null, rule, edited && (turned || !!drag), now, target, named);
    }

    function frame(now: number) {
      request = requestAnimationFrame(frame);
      rect = pictureRect(host);
      const target = live(), graph = $sharedContextStore?.graph;
      if (graph !== watched) {
        unwatch?.();
        watched = graph;
        unwatch = watched?.scheduler.subscribe(() => { if (live()?.cookState === 'stale') sense(); });
      }
      sense();
      const changed = stale;
      stale = false;
      const settings = $viewportSettings;
      const shown = settings.overlay === 'always' || (settings.overlay === 'moving' && (now < movingUntil || !!drag));
      const ratio = window.devicePixelRatio || 1, width = host.clientWidth, height = host.clientHeight;
      const key = JSON.stringify([rect, shown, settings, hot, pivot, ratio, width, height, !!overlay]);
      if (!changed && key === drawn) return;
      drawn = key;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      parts = [];
      if (!overlay || !rect) return;
      const drawing = drawOverlay(overlay, { wires: shown, grid: shown && settings.grid, axes: shown && settings.axes, selected: selectedObject(overlay, target?.id, $editorSelection)?.id ?? null });
      const at = pivot && overlay.view.project(pivot);
      if (at) drawing.marks.push({ at, color: '#ffffff', size: 5 });
      paintOverlay(ctx, drawing, rect, shown && settings.wireOnly ? getComputedStyle(host).backgroundColor : null, rect.picture);
      if (!rect.picture) paintGate(ctx, rect, settings.gate); // in Fill, FillView draws the frame and the gate
      const object = selectedObject(overlay, target?.id, $editorSelection), owner = object && named(handleNode(object, settings.tool));
      if (!object || !owner) return;
      parts = handleParts(object, settings.tool, { view: overlay.view, width: rect.width, height: rect.height }, owner.parameters);
      paintHandles(ctx, parts, settings.tool, rect, hot);
    }
    request = requestAnimationFrame(frame);

    const local = (e: PointerEvent) => {
      const box = host.getBoundingClientRect();
      return { x: e.clientX - box.x - (rect?.x ?? 0), y: e.clientY - box.y - (rect?.y ?? 0) };
    };
    const down = (e: PointerEvent) => {
      const el = e.target as HTMLElement;
      press = null;
      if (drag || !overlay || !rect || e.button !== 0 || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey || !host.contains(el) || el.closest(SKIP)) return;
      const { x, y } = local(e), part = hitHandle(parts, x, y), object = selectedObject(overlay, node?.id, $editorSelection);
      const target = object && named(handleNode(object, $viewportSettings.tool));
      const update = part && object && target ? beginHandleDrag({
        object, tool: $viewportSettings.tool, part, params: target.parameters.map(({ name, value }) => ({ name, value })),
        frame: { view: overlay.view, width: rect.width, height: rect.height }, x, y,
      }) : null;
      if (!update || !part) { press = { id: e.pointerId, x: e.clientX, y: e.clientY }; return; }
      e.stopImmediatePropagation();
      e.preventDefault();
      host.setPointerCapture(e.pointerId);
      hot = part.axis;
      drag = { id: e.pointerId, write: gesture(), update, before: valuesBefore(named, update(x, y)) };
    };
    const move = (e: PointerEvent) => {
      hovered = host.contains(e.target as HTMLElement);
      const { x, y } = local(e);
      if (drag) {
        if (e.pointerId !== drag.id) return;
        e.stopPropagation();
        drag.write(drag.update(x, y));
      } else if (press?.id === e.pointerId) {
        // Held back from CameraRig, so a click never nudges the camera.
        if (Math.hypot(e.clientX - press.x, e.clientY - press.y) <= CLICK) e.stopPropagation();
        else press = null;
      } else hot = hovered && e.buttons === 0 ? hitHandle(parts, x, y)?.axis : undefined;
    };
    const up = (e: PointerEvent) => {
      if (drag?.id === e.pointerId) {
        drag = null;
        if (host.hasPointerCapture(e.pointerId)) host.releasePointerCapture(e.pointerId);
      } else if (press?.id === e.pointerId && e.type === 'pointerup' && overlay && rect && node) {
        const { x, y } = local(e), object = pickObject(overlay, x / rect.width, y / rect.height);
        if (object) editorSelection.set({ nodeId: object.node ?? node.id, prop: object.prop ?? '', itemId: object.id });
        else if (selectedId) editorSelection.set(null);
      }
      press = null;
    };
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const mine = host.contains(el) || (el === document.body && hovered)
        || ($studioMode === 'editor' && !el?.closest?.('[data-viewer-drop]'));
      if (!overlay || !mine) return;
      const action = viewportAction(e, $sharedContextStore?.graph?.editor as EditorDeclaration | undefined);
      if (!action || !act(action)) return;
      e.preventDefault();
      // Handled once, here: not by a second Viewer, nor the graph behind it.
      e.stopImmediatePropagation();
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    window.addEventListener('keydown', key, true);
    return () => {
      cancelAnimationFrame(request);
      unwatch?.();
      unwatchMode();
      refiner.destroy();
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      window.removeEventListener('keydown', key, true);
    };
  });
</script>

<canvas class="viewport-overlay" bind:this={canvas}></canvas>
{#if overlay}
  <!-- The place is outside the bar, so the crops list opens above a bar that scrolls (editorTouch.css). -->
  <div class="viewport-tools-place"><div class="viewport-tools-bar" role="toolbar" aria-label="Viewer overlay and handles">
    <button class:on={$viewportSettings.overlay !== 'off'} on:click={() => act('overlay')} title="Overlay: off, while moving, always (W)">Overlay: {MODE_LABELS[$viewportSettings.overlay]}</button>
    <button class:on={$viewportSettings.wireOnly} disabled={$viewportSettings.overlay === 'off'} on:click={() => updateSettings({ wireOnly: !$viewportSettings.wireOnly })} title="Hide the picture while the overlay shows">Wire only</button>
    {#if overlay.scene.grid}<button class:on={$viewportSettings.grid} on:click={() => updateSettings({ grid: !$viewportSettings.grid })} title="Grid in the overlay">Grid</button>{/if}
    {#if overlay.scene.axes}<button class:on={$viewportSettings.axes} on:click={() => updateSettings({ axes: !$viewportSettings.axes })} title="Axes in the overlay">Axes</button>{/if}
    {#if tools.length}
      <span class="sep"></span>
      {#each TOOLS as { tool, label, title }}
        <button class:on={$viewportSettings.tool === tool} disabled={tool !== 'off' && !tools.includes(tool)} on:click={() => updateSettings({ tool })} {title}>{label}</button>
      {/each}
    {/if}
    {#if canFrame}
      <span class="sep"></span>
      <button on:click={() => aim('frame')} title="Frame the selected object, or everything (F)">Frame</button>
      {#if !overlay.scene.camera}<button class:on={!!pivot} on:click={() => aim('pivot')} title="Centre the selected object and orbit about it (G)">Pivot</button>{/if}
    {/if}
    {#if node && cameraId}<CropTools live={() => named(cameraId)} nodeId={cameraId} {camera} />{/if}
  </div></div>
{/if}

<style>
  .viewport-overlay { position: absolute; inset: 0; width: 100%; height: 100%; z-index: 10; pointer-events: none; }
  .viewport-tools-place { position: absolute; bottom: 40px; left: 8px; /* above the image viewer's own controls */ max-width: calc(100% - 16px); z-index: 15; }
  .viewport-tools-bar {
    display: flex; flex-wrap: wrap; gap: 3px; align-items: center; padding: 3px 6px; border-radius: 4px;
    font-size: 11px; color: var(--text-tertiary); background: var(--surface-panel);
  }
  button { font: inherit; color: var(--text-secondary); background: transparent; border: 1px solid transparent; border-radius: 3px; padding: 1px 5px; cursor: pointer; }
  button:hover:not(:disabled) { border-color: var(--border-subtle); color: var(--text-primary); }
  button:disabled { opacity: 0.4; cursor: default; }
  .on { color: var(--accent); border-color: var(--accent); }
  .sep { width: 1px; height: 12px; background: var(--border-subtle); margin: 0 3px; }
</style>
