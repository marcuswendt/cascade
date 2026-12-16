<!-- Output ports hung under the bottom edge of an annotation box (image, text). -->
<script lang="ts">
  import { createEventDispatcher } from 'svelte';
  import { getCanvasHost } from '../host';
  import type { Annotation } from '../types';

  const { getPortColor } = getCanvasHost().theme;

  export let annotation: Annotation;
  /** Box size in canvas pixels; the ports sit at the middle of the bottom edge. */
  export let width: number;
  export let height: number;

  const dispatch = createEventDispatcher();
</script>

{#if annotation.outputs && annotation.outputs.length > 0}
  {#each annotation.outputs as port (port.id)}
    {@const portColor = getPortColor(port)}
    <div
      class="port annotation-port"
      data-node-id={annotation.id}
      data-port-id={port.id}
      data-port-type="output"
      style="position: absolute; left: {width / 2}px; top: {height}px; transform: translate(-50%, -50%);"
      on:mousedown={(e) => dispatch('portMouseDown', { nodeId: annotation.id, portId: port.id, portType: 'output', event: e })}
      role="button"
      aria-label="Output port {port.name}"
      tabindex="0"
    >
      <div class="port-dot" style="background-color: {portColor};"></div>
    </div>
  {/each}
{/if}

<style>
  .port {
    width: 12px;
    height: 12px;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: crosshair;
  }

  .port-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    border: 1px solid var(--tint-half);
  }

  .annotation-port {
    pointer-events: auto;
  }
</style>
