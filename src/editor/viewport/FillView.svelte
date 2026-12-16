<script context="module" lang="ts">
  import type { Node as CookedNode } from '@/nodes/Node';

  /**
   * The panel whose shape a node cooks at. Two Viewers on one node would
   * otherwise take turns sizing it and recook every frame; the others draw the
   * frame over the same picture, which holds it in the middle whatever its shape.
   */
  const owners = new WeakMap<CookedNode, symbol>();
</script>

<script lang="ts">
  /**
   * Fill and Original for a node that renders its own picture through a camera
   * in its props (fillFrame.ts). Fill cooks at the panel's shape, cheaper while
   * the camera or the panel moves and at the frame's own density once both
   * rest, and draws the output frame (or the Gate inside it) with the outside
   * dimmed. Original cooks the frame exactly as it renders. Loaded by
   * ViewerPanel like CameraRig.
   */
  import { onMount } from 'svelte';
  import type { Graph } from '@/nodes/Graph';
  import type { Node } from '@/nodes/Node';
  import { onNeedStoredProps } from '@/nodes/cookOverrides';
  import { sharedContextStore } from '../dockview/renderer';
  import { studioMode } from '../editorMode';
  import { gateFrame } from './cropGate';
  import { gateRatio } from '../../../packages/contracts/src/index.js';
  import { applyOverrides, canGrowTall, fillCook, fillOverrides, fillTarget, type FillCook } from './fillFrame';
  import { readCamera } from './paramCamera';
  import { pictureRect } from './pictureRect';
  import { updateSettings, viewportSettings } from './viewportControls';

  export let node: Node | null;
  export let host: HTMLElement;

  /** Milliseconds without camera or panel movement before the cook refines. */
  const IDLE = 250;

  let canvas: HTMLCanvasElement;
  let eligible = false;
  let cook: FillCook | null = null;
  $: fill = $viewportSettings.fill ?? $studioMode === 'editor';

  const live = (): Node | null => (node && $sharedContextStore?.graph?.getNode?.(node.id)) || node;

  onMount(() => {
    const ctx = canvas.getContext('2d')!;
    let request = 0, resting = false, drawn = '', camera = '', panel = '', movingUntil = 0, showing = false;
    let held: { node: Node; values: Record<string, number> } | null = null;
    let watched: Graph | undefined, unwatch: (() => void) | undefined;
    const me = Symbol('fill');

    // Cleared before the substitutes go: marking the node dirty can run sense() again from the scheduler.
    const release = () => {
      const last = held;
      held = null;
      if (last) {
        if (owners.get(last.node) === me) owners.delete(last.node);
        applyOverrides(last.node, last.values, {});
      }
      showing = false;
      cook = null;
      delete host.dataset.fillAspect;
    };
    const forget = onNeedStoredProps(release);

    /** Runs each frame, and as an edit marks the node stale: before the Viewer cooks it, so a turn never starts with a full-size cook. */
    let sensing = false;
    function sense() {
      if (sensing) return; // a substitute marking the node dirty calls back in through the scheduler
      sensing = true;
      try { resize(); } finally { sensing = false; }
    }

    function resize() {
      const now = performance.now(), current = live(), target = fillTarget(current);
      eligible = !!target;
      if (!target || !fill) return release();
      if (held && held.node !== target.node) release();
      const values = readCamera(target.rig, target.node.parameters);
      const ratio = window.devicePixelRatio || 1, width = host.clientWidth * ratio, height = host.clientHeight * ratio;
      const nextCamera = JSON.stringify(values), nextPanel = `${width}x${height}`;
      if ((camera && nextCamera !== camera) || (panel && nextPanel !== panel)) movingUntil = now + IDLE;
      camera = nextCamera;
      panel = nextPanel;
      // A hidden panel (a background tab) gives the node up to one that shows it.
      if (!width || !height) return release();
      const frame = { width: Number(target.node.parameters.find(p => p.name === target.width)!.value), height: Number(target.node.parameters.find(p => p.name === target.height)!.value) };
      host.dataset.fillAspect = String(frame.width / frame.height);
      showing = true;
      const owner = owners.get(target.node);
      if (owner && owner !== me) { cook = null; return; } // another Viewer sizes this cook: only draw the frame
      owners.set(target.node, me);
      const sized = fillCook({ width, height }, frame, now < movingUntil, canGrowTall(target.rig, values));
      if (sized.width !== cook?.width || sized.height !== cook?.height || sized.grow !== cook?.grow) cook = sized;
      const next = fillOverrides(target, sized);
      applyOverrides(target.node, held?.node === target.node ? held.values : {}, next);
      held = { node: target.node, values: next };
    }

    /** Every frame only while Fill is on a node: a frame always requested keeps an idle Studio's compositor awake (Viewer.svelte). */
    function paint() {
      try {
        const graph = $sharedContextStore?.graph;
        if (graph !== watched) {
          unwatch?.();
          watched = graph;
          unwatch = watched?.scheduler.subscribe(() => { if (live()?.cookState === 'stale') sense(); });
        }
        sense();
      } finally { // scheduled whatever happens, so one throw never leaves the panel without Fill
        resting = !showing;
        request = showing ? requestAnimationFrame(paint) : window.setTimeout(paint, 300);
      }
      const rect = showing ? pictureRect(host) : null, gate = $viewportSettings.gate;
      const ratio = window.devicePixelRatio || 1, width = host.clientWidth, height = host.clientHeight;
      const key = JSON.stringify([rect, gate, ratio, width, height]);
      if (key === drawn) return;
      drawn = key;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      if (!rect?.picture) return;
      // The frame, or the Gate inside it: dim the rest of the picture and outline it, dark under light.
      const shape = gateRatio(gate), inner = shape === null ? rect : gateFrame(rect, shape), outer = rect.picture;
      ctx.beginPath();
      ctx.rect(outer.x, outer.y, outer.width, outer.height);
      ctx.rect(inner.x, inner.y, inner.width, inner.height);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
      ctx.fill('evenodd');
      const outline = (r: { x: number; y: number; width: number; height: number }, light: string) => {
        for (const [color, line] of [['rgba(0, 0, 0, 0.5)', 3], [light, 1]] as const) {
          ctx.strokeStyle = color;
          ctx.lineWidth = line;
          ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.width - 1, r.height - 1);
        }
      };
      if (inner !== rect) outline(rect, 'rgba(255, 255, 255, 0.35)');
      outline(inner, 'rgba(255, 255, 255, 0.9)');
    }
    paint();

    return () => {
      if (resting) clearTimeout(request);
      else cancelAnimationFrame(request);
      unwatch?.();
      forget();
      release();
    };
  });
</script>

<canvas class="fill-gate" bind:this={canvas}></canvas>
{#if eligible}
  <div class="fill-bar" role="group" aria-label="Viewer frame">
    <button class:on={fill} aria-pressed={fill} on:click={() => updateSettings({ fill: true })}
      title="Fill the panel: the same camera with a wider frame, and the output frame drawn as a gate">Fill</button>
    <button class:on={!fill} aria-pressed={!fill} on:click={() => updateSettings({ fill: false })}
      title="The frame exactly as it renders, at its width and height">Original</button>
    {#if fill && cook}<span class="size" title="Cook size: overscan at the panel's shape">{cook.width}×{cook.height}</span>{/if}
  </div>
{/if}

<style>
  .fill-gate { position: absolute; inset: 0; width: 100%; height: 100%; z-index: 9; pointer-events: none; }
  .fill-bar {
    position: absolute; top: 8px; left: 8px; z-index: 15; display: flex; gap: 3px; align-items: center;
    padding: 3px 6px; border-radius: 4px; font-size: 11px; color: var(--text-tertiary); background: var(--surface-panel);
  }
  button { font: inherit; color: var(--text-secondary); background: transparent; border: 1px solid transparent; border-radius: 3px; padding: 1px 5px; cursor: pointer; }
  button:hover { border-color: var(--border-subtle); color: var(--text-primary); }
  .on { color: var(--accent); border-color: var(--accent); }
  .size { margin-left: 3px; font-variant-numeric: tabular-nums; }
</style>
