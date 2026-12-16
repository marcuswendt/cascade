<script lang="ts">
  /** Crop gate, HUD and named crops. Sits inside `.viewport-tools-bar` (ViewportTools); the HUD and the list open above it. */
  import type { Node } from '@/nodes/Node';
  import { sharedContextStore } from '../dockview/renderer';
  import { GATES, readGate } from './cropGate';
  import { cameraReadout, declaredCrops, renamed, withCrop } from './crops';
  import { detectCameraRig, readCamera, snapshotCamera, snapshotChanges, type CameraValues } from './paramCamera';
  import { parameterGesture, updateSettings, viewportSettings } from './viewportControls';
  import { bookmarkScope, bookmarksRevision, loadBookmarks, loadCrops, saveCrops, viewKey, type SavedCrop } from './viewMemory';

  /** The node as it is now: undo rebuilds nodes. */
  export let live: () => Node | null;
  export let nodeId: string;
  /** The node's camera values, or null when it has no camera props. */
  export let camera: CameraValues | null;

  let open = false, name = '', message = '';
  let editing: string | null = null, draft = '';

  $: gate = $viewportSettings.gate;
  $: gates = gate && !GATES.includes(gate) ? [...GATES, gate] : GATES;
  $: key = viewKey(bookmarkScope(), nodeId, 'camera');
  $: saved = $bookmarksRevision >= 0 ? loadCrops(key) : [];
  $: declared = declaredCrops($sharedContextStore?.graph?.editor as Parameters<typeof declaredCrops>[0], nodeId);

  function pickGate(event: Event) {
    const select = event.currentTarget as HTMLSelectElement;
    updateSettings({ gate: select.value || null });
    select.blur(); // a focused select would take the viewer's keys
  }

  function store(crops: readonly SavedCrop[]) {
    saveCrops(key, crops);
    bookmarksRevision.update(n => n + 1);
  }

  function save() {
    const node = live(), rig = node && detectCameraRig(node.parameters);
    if (!node || !rig) return;
    store(withCrop(loadCrops(key), name, { camera: snapshotCamera(rig, readCamera(rig, node.parameters)), ...(gate ? { gate } : {}) }));
    name = '';
  }

  function apply(crop: Pick<SavedCrop, 'camera' | 'gate'>) {
    const node = live(), rig = node && detectCameraRig(node.parameters);
    message = loadBookmarks(key).locked ? 'The camera is locked.' : '';
    if (!rig || message) return;
    parameterGesture(live, () => $sharedContextStore?.onRecordHistory?.())(snapshotChanges(rig, crop.camera));
    updateSettings({ gate: readGate(crop.gate) });
  }

  function rename() {
    if (editing === null) return;
    const next = renamed(loadCrops(key), editing, draft);
    message = next ? '' : 'That name is empty or taken.';
    if (next) { store(next); editing = null; }
  }
</script>

<span class="sep"></span>
<label title="Crop gate: dims the picture outside this frame. Only a viewing aid, never exported">Gate
  <select class:on={!!gate} value={gate ?? ''} on:change={pickGate}>
    <option value="">Off</option>
    {#each gates as choice}<option value={choice}>{choice}</option>{/each}
  </select>
</label>
<button class:on={$viewportSettings.hud} on:click={() => updateSettings({ hud: !$viewportSettings.hud })} title="Camera values and navigation hints (I)">HUD</button>
{#if camera}<button class:on={open} aria-expanded={open} on:click={() => { open = !open; message = ''; }} title="Saved views with their gate">Crops</button>{/if}

<div class="above">
  {#if $viewportSettings.hud}
    <div class="hud">
      {#if camera}<div>{cameraReadout(camera)}</div><div>Drag orbit · Shift-drag pan · Wheel zoom · F frame · 1-9 views</div>
      {:else}<div>Click select · F frame · W overlay</div>{/if}
    </div>
  {/if}
  {#if open && camera}
    <div class="crops" role="group" aria-label="Crops">
      {#each declared as crop}
        <div class="row"><button class="name" on:click={() => apply(crop)}>{crop.name}</button><small>{crop.gate ?? ''}</small></div>
      {/each}
      {#each saved as crop (crop.name)}
        <div class="row">
          {#if editing === crop.name}
            <input aria-label="New name" bind:value={draft} on:keydown={(e) => { if (e.key === 'Enter') rename(); else if (e.key === 'Escape') editing = null; }} />
            <button on:click={rename}>OK</button>
          {:else}
            <button class="name" on:click={() => apply(crop)}>{crop.name}</button><small>{crop.gate ?? ''}</small>
            <button on:click={() => { editing = crop.name; draft = crop.name; }}>Rename</button>
            <button aria-label={`Delete ${crop.name}`} on:click={() => store(loadCrops(key).filter(c => c.name !== crop.name))}>×</button>
          {/if}
        </div>
      {/each}
      <div class="row">
        <input aria-label="Crop name" placeholder="Crop name" bind:value={name} on:keydown={(e) => { if (e.key === 'Enter') save(); }} />
        <button on:click={save}>{saved.some(crop => crop.name === name.trim()) ? 'Replace' : 'Save'}</button>
      </div>
      {#if message}<div role="status">{message}</div>{/if}
    </div>
  {/if}
</div>

<style>
  label { display: inline-flex; gap: 3px; align-items: center; }
  button, select { font: inherit; color: var(--text-secondary); background: transparent; border: 1px solid transparent; border-radius: 3px; padding: 1px 5px; cursor: pointer; }
  button:hover, select:hover { border-color: var(--border-subtle); color: var(--text-primary); }
  .on { color: var(--accent); border-color: var(--accent); }
  .sep { width: 1px; height: 12px; background: var(--border-subtle); margin: 0 3px; }
  .above { position: absolute; left: 0; bottom: calc(100% + 4px); max-width: 100%; display: flex; flex-direction: column; align-items: flex-start; gap: 4px; pointer-events: none; }
  .hud { padding: 5px 8px; border-radius: 4px; color: #fff; background: rgba(0, 0, 0, 0.65); font-variant-numeric: tabular-nums; }
  .crops { pointer-events: auto; width: 240px; max-width: 100%; max-height: 40vh; overflow: auto; box-sizing: border-box; padding: 4px 6px; border-radius: 4px; background: var(--surface-panel); }
  .row { display: flex; align-items: center; gap: 4px; min-height: 26px; }
  .name { flex: 1; min-width: 0; text-align: left; color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  input { flex: 1; min-width: 0; font: inherit; color: var(--text-primary); background: transparent; border: 1px solid var(--border-subtle); border-radius: 3px; padding: 2px 5px; }
</style>
