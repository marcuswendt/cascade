<script lang="ts">
  import { onMount } from 'svelte';
  import type { CascadePanelParams } from '../dockview/types';
  import { getSharedContext } from '../dockview/renderer';
  import { dockviewStore } from '../dockview/dockview-store.svelte';
  import {
    createProjectPanelApi,
    loadProjectPanel,
    type ProjectPanelModule,
  } from '../projectPanels';

  export let panelParams: CascadePanelParams;
  export let panelApi: { close(): void };
  export let loader: (name: string) => Promise<ProjectPanelModule> = loadProjectPanel;

  let host: HTMLDivElement;
  let error = '';

  onMount(() => {
    let disposed = false;
    let cleanup: (() => void) | void;
    let sizes: ResizeObserver | undefined;
    const controller = new AbortController();
    const name = panelParams.projectPanelName;
    if (!name) {
      error = 'Project panel name is missing';
      return;
    }

    loader(name).then(async loaded => {
      if (disposed) return;
      const mounted = await loaded.mount(host, createProjectPanelApi({
        context: getSharedContext,
        close: () => panelApi.close(),
        sourceNodeId: panelParams.sourceNodeId,
        signal: controller.signal,
      }));
      if (disposed) { mounted?.(); return; }
      cleanup = mounted;
      if (typeof ResizeObserver === 'undefined') return;
      // A panel that replaces the generated rows has only presets and versions above it.
      const share = () => (getSharedContext()?.graph?.editor?.panel?.placement === 'replace' ? 0.75 : 0.5);
      sizes = new ResizeObserver(() => dockviewStore.fitEditorPanel(panelParams.id, contentHeight(), share()));
      for (const child of host.children) sizes.observe(child);
    }).catch(cause => {
      if (!disposed) error = cause instanceof Error ? cause.message : String(cause);
    });

    return () => {
      disposed = true;
      controller.abort();
      sizes?.disconnect();
      cleanup?.();
    };
  });

  /** What the panel's content needs; the host itself fills its group, so it is measured unstretched. */
  function contentHeight(): number {
    host.style.height = 'auto';
    const height = host.scrollHeight;
    host.style.height = '';
    return height;
  }
</script>

{#if error}
  <div class="panel-error" role="alert">{error}</div>
{:else}
  <div class="project-panel" bind:this={host}></div>
{/if}

<style>
  .project-panel { width: 100%; height: 100%; overflow: auto; }
  .panel-error { padding: 16px; color: var(--status-error); }
</style>
