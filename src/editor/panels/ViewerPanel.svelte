<script lang="ts">
  import { onMount } from 'svelte';
  import { get } from 'svelte/store';
  import type { CascadePanelParams } from '../dockview/types';
  import type { Graph } from '@/nodes/Graph';
  import type { Node } from '@/nodes/Node';
  import type { Annotation } from '@/nodes/annotations/Annotation';
  import type { Vec3Tuple, ViewportRig } from '../../../packages/contracts/src/index.js';
  import { loopAbove } from '@/nodes/loopBoxes';
  import { viewportHookOf, viewportHooksRevision } from '@/nodes/viewportHooks';
  import Viewer from '../Viewer.svelte';
  import {
    sharedContextStore,
    panelLockStore,
    reconcilePanelLock,
    resolveLockedNode,
    restorePanelLock,
    unlockPanel,
  } from '../dockview/renderer';
  import { graphStructure } from '../stores/graphStructure';
  import { dockviewStore } from '../dockview/dockview-store.svelte';
  import { viewerTitle } from '../viewerDrag';
  import { studioMode } from '../editorMode';

  export let panelId: string;
  export let panelApi: any;
  export let panelParams: CascadePanelParams | undefined = undefined;

  // Props from shared context
  export let graph: Graph | undefined = undefined;
  export let selectedNode: Node | null = null;
  export let selectedAnnotationId: string | null = null;
  let panelEl: HTMLDivElement | undefined;
  /** The point orbits hold still (Centre pivot), set by ViewportTools and read by CameraRig. */
  let pivot: Vec3Tuple | null = null;
  /** What the camera props measure, from the node's hook: set and read the same way. */
  let measures: ViewportRig | undefined;
  $: if (!hasViewportHook) measures = undefined;
  // Undo rebuilds nodes, so the hook is looked up on the live one by id.
  $: hasViewportHook = $viewportHooksRevision >= 0 && !!displayNode
    && !!(viewportHookOf(graph?.getNode(displayNode.id)) ?? viewportHookOf(displayNode));

  // A lock saved with the layout comes back as an id; the node binds once
  // the graph holding it has loaded.
  if (panelParams?.lockedNodeId) restorePanelLock(panelId, panelParams.lockedNodeId, panelParams.lockedNodePath ?? null);

  // The node to actually display (locked or selected)
  $: lockState = $panelLockStore.get(panelId);
  // Editor mode hides the control that unlocks a viewer, so a lock waits there until Studio is back.
  $: isLocked = $studioMode !== 'editor' && (lockState?.isLocked ?? false);
  $: lockedNode = lockState?.isLocked
    ? (lockState.lockedNode ?? (() => {
        const resolved = resolveLockedNode(lockState, graph);
        return resolved.kind === 'node' ? resolved.node : null;
      })())
    : null;
  $: displayNode = isLocked ? lockedNode : selectedNode;
  // Wiring an open loop puts nodes in it, so the structure is read too. Editor mode shows results only.
  $: inLoop = $graphStructure >= 0 && $studioMode === 'studio' && !!displayNode && !!loopAbove<Node>(displayNode);
  // Pinned to a node the loaded graph does not have: say so, and keep the pin
  // (it binds again if the node comes back), rather than quietly falling back
  // to the selection.
  $: missingNodeId = isLocked && !lockedNode && !lockState?.lockedAnnotationId
    && resolveLockedNode(lockState!, graph).kind === 'missing'
    ? (lockState?.lockedNodeId ?? null)
    : null;

  // Follow a rename or a rebuilt graph; drop the lock when its node is
  // deleted. Subscriptions rather than a `$:` block, because a store written
  // from inside a reactive pass does not re-run the statements that read it.
  onMount(() => {
    const reconcile = () => reconcilePanelLock(panelId, get(sharedContextStore)?.graph ?? graph);
    const unsubscribers = [
      sharedContextStore.subscribe(reconcile),
      graphStructure.subscribe(reconcile),
      panelLockStore.subscribe(reconcile),
    ];
    return () => unsubscribers.forEach(unsubscribe => unsubscribe());
  });

  // Persist the lock with the layout (the layout autosaves panel params).
  let persistedLockId: string | undefined = panelParams?.lockedNodeId;
  let persistedLockPath: string | undefined = panelParams?.lockedNodePath;
  $: {
    const pinned = lockState?.isLocked && !lockState.lockedAnnotationId;
    const nextId = pinned ? (lockState!.lockedNode?.id ?? lockState!.lockedNodeId ?? undefined) : undefined;
    const nextPath = pinned ? (lockState!.lockedNodePath ?? undefined) : undefined;
    if ((nextId !== persistedLockId || nextPath !== persistedLockPath) && panelApi?.updateParameters) {
      persistedLockId = nextId;
      persistedLockPath = nextPath;
      panelApi.updateParameters({ lockedNodeId: nextId, lockedNodePath: nextPath });
      // The layout otherwise autosaves every 30 s; a lock should survive a
      // reload straight after it was set.
      dockviewStore.saveLayout();
    }
  }

  // Resolve the selected annotation
  let resolvedAnnotation: Annotation | null = null;
  $: {
    if (selectedAnnotationId && graph) {
      resolvedAnnotation = graph.getAnnotation(selectedAnnotationId);
    } else {
      resolvedAnnotation = null;
    }
  }

  // Subscribe to context store for reactive updates
  $: if ($sharedContextStore) {
    graph = $sharedContextStore.graph;
    selectedNode = $sharedContextStore.selectedNode;
    selectedAnnotationId = $sharedContextStore.selectedAnnotation;
  }

  // Update panel title when display node/annotation changes. A lock reads
  // from the tab's lock icon, so the title carries only what is shown.
  $: {
    if (panelApi?.setTitle) {
      void $graphStructure;
      panelApi.setTitle(viewerTitle(displayNode?.id ?? null, resolvedAnnotation
        ? (resolvedAnnotation.caption || resolvedAnnotation.type)
        : null));
    }
  }
</script>

<div class="panel-wrapper" data-viewer-drop={panelId}>
  <div class="stage" bind:this={panelEl}>
  <Viewer {graph} selectedNode={displayNode} selectedAnnotation={resolvedAnnotation} />
  {#if panelEl && !resolvedAnnotation}
    {#await import('../viewport/CameraRig.svelte') then rig}
      <svelte:component this={rig.default} host={panelEl} node={displayNode} bind:pivot {measures} />
    {/await}
  {/if}
  {#if panelEl && !resolvedAnnotation}
    {#await import('../viewport/FillView.svelte') then fill}
      <svelte:component this={fill.default} host={panelEl} node={displayNode} />
    {/await}
  {/if}
  {#if panelEl && !resolvedAnnotation && hasViewportHook}
    {#await import('../viewport/ViewportTools.svelte') then tools}
      <svelte:component this={tools.default} host={panelEl} node={displayNode} bind:pivot bind:measures />
    {/await}
  {/if}
  {#if inLoop && graph && displayNode && !resolvedAnnotation}
    {#await import('../viewport/LoopPassTools.svelte') then passes}
      <div class="loop-pass-place">{#key graph}<svelte:component this={passes.default} {graph} node={displayNode} />{/key}</div>
    {/await}
  {/if}
  {#if graph && displayNode && !resolvedAnnotation}
    {#await import('../viewport/NodeNotices.svelte') then notices}
      {#key graph}<svelte:component this={notices.default} {graph} node={displayNode} />{/key}
    {/await}
  {/if}
  </div>
  {#if missingNodeId}
    <div class="missing-node" role="status">
      <span>Pinned to <code>{missingNodeId}</code>, which is not in this graph.</span>
      <button type="button" on:click={() => unlockPanel(panelId)}>Unpin</button>
    </div>
  {/if}
</div>

<style>
  .panel-wrapper {
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: var(--surface-void);
    position: relative;
    display: flex;
    flex-direction: column;
  }

  .stage { position: relative; flex: 1; min-height: 0; }

  /* Over the bottom of the picture, not beside it: the picture keeps its size when the strip appears. */
  .loop-pass-place { position: absolute; left: 0; right: 0; bottom: 0; z-index: 2; }

  /* A node dragged out of the graph is hovering this viewer (or its tab). */
  .panel-wrapper:global(.cascade-viewer-drop-target)::after {
    content: '';
    position: absolute;
    inset: 0;
    border: 2px solid var(--accent);
    background: color-mix(in oklch, var(--accent) 10%, transparent);
    pointer-events: none;
  }

  .missing-node {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 16px;
    text-align: center;
    font-size: 12px;
    color: var(--text-subtle);
    background: var(--surface-void);
  }

  .missing-node code {
    color: var(--text-primary);
  }

  .missing-node button {
    font: inherit;
    color: var(--text-secondary);
    background: var(--surface-panel-alt);
    border: 1px solid var(--border-subtle);
    border-radius: 3px;
    padding: 2px 10px;
    cursor: pointer;
  }

  :global(.cascade-tab.cascade-viewer-drop-target) {
    box-shadow: inset 0 -2px 0 var(--accent);
    color: var(--text-primary);
  }
</style>
