<script lang="ts">
  import { createEventDispatcher } from 'svelte';
  import type { Annotation, LineLink } from '../types';
  import { linkEnds, linkMarkStyle, type Box } from '../link';

  export let annotation: Annotation & LineLink & { endPosition?: { x: number; y: number } };
  export let isSelected: boolean = false;
  /** Element boxes by id, for ends that follow `from` / `to` (../link). */
  export let elementBoxes: ReadonlyMap<string, Box> = new Map();

  const dispatch = createEventDispatcher();

  $: style = (annotation as any).style || {};
  $: ({ start, end } = linkEnds(annotation, elementBoxes));
  $: mark = linkMarkStyle(annotation.mark);
  $: strokeWidth = (style.strokeWidth || 2) + mark.widthBoost;
  // Theme-following default; an authored stroke colour still wins.
  $: strokeColor = style.strokeColor || mark.color || 'var(--text-default)';
  $: label = annotation.label;
  $: mid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
</script>

<svg
  class="annotation annotation-line"
  class:selected={isSelected}
  data-annotation-id={annotation.id}
  data-link-mark={mark.mark}
  role="button"
  aria-label={label ? `Link: ${label} (${mark.mark})` : 'Line annotation'}
  tabindex="0"
  style="position: absolute; left: 0; top: 0; pointer-events: none;"
  on:click={(e) => dispatch('click', { id: annotation.id, event: e })}
  on:mousedown={(e) => dispatch('mousedown', { id: annotation.id, event: e })}
  on:keydown={(e) => dispatch('keydown', { id: annotation.id, event: e })}
>
  <line
    x1={start.x}
    y1={start.y}
    x2={end.x}
    y2={end.y}
    stroke={strokeColor}
    stroke-width={strokeWidth}
    stroke-dasharray={mark.dash}
    opacity={mark.opacity}
    pointer-events="stroke"
    style="cursor: pointer;"
  />
  {#if label}
    <text
      class="link-label"
      class:dropped={mark.mark === 'dropped'}
      x={mid.x}
      y={mid.y}
      fill={strokeColor}
      opacity={mark.opacity}
      text-anchor="middle"
      dominant-baseline="central"
    >{label}</text>
  {/if}
</svg>

<style>
  .annotation-line {
    overflow: visible;
    width: 100%;
    height: 100%;
  }

  .annotation-line.selected line {
    /* Static dashes: selection is a state, not activity, and marching ants
       repaint the canvas every frame for as long as it lasts. */
    stroke-dasharray: 5, 5;
  }

  /* A halo in the canvas colour keeps the label readable over its own line. */
  .link-label {
    font-size: 12px;
    font-weight: 600;
    paint-order: stroke;
    stroke: var(--surface-void);
    stroke-width: 4px;
    stroke-linejoin: round;
    pointer-events: none;
    user-select: none;
  }

  .link-label.dropped {
    text-decoration: line-through;
  }
</style>
