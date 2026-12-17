<script lang="ts">
  /**
   * Gallery mode: the graph's presets as a grid of pictures, drawn over Editor
   * mode. Tapping one asks the Editor panel to apply it (galleryPick) and opens
   * Editor mode on it. Pictures come from a `--studio` export's baked
   * thumbnails; a preset without one shows its name. Loaded only when shown.
   * Core presets (`pinned`, `tier` or `status` core) come first as large
   * tiles, the rest after in a smaller grid under Experiments.
   */
  import type { EditorPreset } from '../../packages/contracts/src/index.js';
  import { galleryTiers } from './galleryGroups';
  import { galleryPick } from './editorMode';

  export let presets: readonly EditorPreset[] = [];
  export let parameters: readonly { id?: string; appliesPresets?: boolean; options?: readonly unknown[] }[] = [];
  export let thumbnails: Readonly<Record<string, string>> = {};
  export let title = '';
  export let onOpen: () => void = () => {};

  $: tiers = galleryTiers(presets, parameters);
  $: groups = tiers.groups;

  function open(preset: EditorPreset) {
    galleryPick.set(preset.id);
    onOpen();
  }
</script>

{#snippet tile(preset: EditorPreset)}
  <li>
    <button on:click={() => open(preset)} aria-label="Open {preset.label}">
      {#if thumbnails[preset.id]}<img src={thumbnails[preset.id]} alt="" loading="lazy" />{:else}<span class="blank"></span>{/if}
      <span class="label">{preset.label}</span>
    </button>
  </li>
{/snippet}

<div class="gallery" role="region" aria-label="Gallery">
  <header><h1>{title}</h1><button class="editor" on:click={onOpen}>Editor</button></header>
  {#if groups.length === 0 && tiers.core.length === 0}<p class="empty">This graph declares no presets.</p>{/if}
  {#if tiers.core.length}
    <ul class="core" aria-label="Core">
      {#each tiers.core as preset (preset.id)}{@render tile(preset)}{/each}
    </ul>
    {#if groups.length}<h2 class="experiments">Experiments</h2>{/if}
  {/if}
  {#each groups as group (group.name)}
    {#if group.name}<h2 class:sub={tiers.core.length > 0}>{group.name}</h2>{/if}
    <ul class:small={tiers.core.length > 0}>
      {#each group.presets as preset (preset.id)}{@render tile(preset)}{/each}
    </ul>
  {/each}
</div>

<style>
  .gallery {
    position: fixed;
    inset: 0;
    z-index: 900;
    overflow-y: auto;
    padding: 16px 20px 32px;
    box-sizing: border-box;
    background: var(--surface-app);
    color: var(--text-secondary, #ccc);
  }
  header { display: flex; align-items: center; gap: 12px; margin-bottom: 8px; }
  h1 { flex: 1; margin: 0; font-size: 15px; font-weight: 600; color: var(--text-primary, #eee); }
  h2 { margin: 20px 0 8px; font-size: 10px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; color: var(--text-muted, #888); }
  h2.experiments { margin-top: 28px; font-size: 11px; color: var(--text-secondary, #ccc); }
  h2.sub { margin-top: 12px; }
  ul { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 12px; margin: 0; padding: 0; list-style: none; }
  ul.core { grid-template-columns: repeat(auto-fill, minmax(360px, 1fr)); gap: 16px; }
  ul.small { grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 10px; }
  li button { display: block; width: 100%; padding: 0; background: none; border: 1px solid var(--border-subtle, #333); border-radius: 4px; overflow: hidden; color: inherit; cursor: pointer; text-align: left; }
  li button:hover, li button:focus-visible { border-color: var(--border-strong, #888); }
  img, .blank { display: block; width: 100%; aspect-ratio: 4 / 3; object-fit: cover; background: var(--surface-panel); }
  .label { display: block; padding: 6px 8px; font-size: 11px; }
  ul.core .label { padding: 8px 10px; font-size: 13px; color: var(--text-primary, #eee); }
  .editor { font-size: 11px; padding: 4px 10px; background: none; border: 1px solid var(--border-subtle, #333); border-radius: 3px; color: var(--text-primary, #eee); cursor: pointer; }
  .empty { font-size: 11px; }
</style>
