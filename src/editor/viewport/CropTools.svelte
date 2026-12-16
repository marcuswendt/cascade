<script lang="ts">
  /** The crop part of the viewer's tools bar: the gate. Sits inside `.viewport-tools-bar` (ViewportTools). */
  import { GATES } from './cropGate';
  import { updateSettings, viewportSettings } from './viewportControls';

  $: gate = $viewportSettings.gate;
  $: gates = gate && !GATES.includes(gate) ? [...GATES, gate] : GATES;

  function pickGate(event: Event) {
    const select = event.currentTarget as HTMLSelectElement;
    updateSettings({ gate: select.value || null });
    select.blur(); // a focused select would take the viewer's keys
  }
</script>

<span class="sep"></span>
<label title="Crop gate: dims the picture outside this frame. Only a viewing aid, never exported">Gate
  <select class:on={!!gate} value={gate ?? ''} on:change={pickGate}>
    <option value="">Off</option>
    {#each gates as choice}<option value={choice}>{choice}</option>{/each}
  </select>
</label>

<style>
  label { display: inline-flex; gap: 3px; align-items: center; }
  select { font: inherit; color: var(--text-secondary); background: transparent; border: 1px solid transparent; border-radius: 3px; padding: 1px 2px; cursor: pointer; }
  select:hover { border-color: var(--border-subtle); color: var(--text-primary); }
  .on { color: var(--accent); border-color: var(--accent); }
  .sep { width: 1px; height: 12px; background: var(--border-subtle); margin: 0 3px; }
</style>
