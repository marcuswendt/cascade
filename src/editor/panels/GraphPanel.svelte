<script lang="ts">
  import { onMount, onDestroy, createEventDispatcher } from 'svelte';
  import type { CascadePanelParams } from '../dockview/types';
  import type { Graph } from '@/nodes/Graph';
  import type { Node } from '@/nodes/Node';
  import { Canvas } from '@cascade/canvas';
  import { studioCanvasHost } from '../canvasHost';
  import { sharedContextStore } from '../dockview/renderer';
  import { dockviewStore } from '../dockview/dockview-store.svelte';
  import { ENABLE_CODE_EDITOR } from '@/config/features';
  import { attachShowInViewerDrag } from '../viewerDrag';

  export let panelApi: any;

  // These props are passed during mount but we'll use the store for reactivity
  export let graph: Graph | undefined = undefined;
  export let selectedNode: Node | null = null;
  export let selectedAnnotation: string | null = null;
  export let activeTool: string = 'select';
  export let presentationMode: boolean = false;
  export let onRecordHistory: (() => void) | undefined = undefined;
  export let onNodeSelect: ((node: Node | null) => void) | undefined = undefined;
  export let onAnnotationSelect: ((annotationId: string | null) => void) | undefined = undefined;
  export let onToolChange: ((tool: string) => void) | undefined = undefined;
  export let onOpenNodePanel: ((position?: { x: number; y: number }) => void) | undefined = undefined;

  const dispatch = createEventDispatcher();
  let canvasRef: any = null;
  let wrapperEl: HTMLElement;

  // Track panel dimensions for resize handling
  let width = 0;
  let height = 0;

  // Store canvas transform state to preserve viewport when switching tabs
  let canvasTransform = { x: 0, y: 0, zoom: 1 };

  // Subscribe to context store for reactive updates
  $: if ($sharedContextStore) {
    graph = $sharedContextStore.graph;
    selectedNode = $sharedContextStore.selectedNode;
    selectedAnnotation = $sharedContextStore.selectedAnnotation;
    activeTool = $sharedContextStore.activeTool || 'select';
    presentationMode = $sharedContextStore.presentationMode || false;
    onRecordHistory = $sharedContextStore.onRecordHistory;
    onNodeSelect = $sharedContextStore.onNodeSelect;
    onAnnotationSelect = $sharedContextStore.onAnnotationSelect;
    onToolChange = $sharedContextStore.onToolChange;
    onOpenNodePanel = $sharedContextStore.onOpenNodePanel;
  }

  function handleNodeSelect(e: CustomEvent<{ node: Node | null }>) {
    if (onNodeSelect) {
      onNodeSelect(e.detail.node);
    }
  }

  function handleAnnotationSelect(e: CustomEvent<{ annotationId: string | null }>) {
    if (onAnnotationSelect) {
      onAnnotationSelect(e.detail.annotationId);
    }
  }

  function handleTransformChange(e: CustomEvent<{ transform: { x: number; y: number; zoom: number } }>) {
    canvasTransform = e.detail.transform;
  }

  function handleOpenNodePanelFromCanvas(e: CustomEvent<{ x: number; y: number }>) {
    if (onOpenNodePanel) {
      onOpenNodePanel(e.detail);
    }
  }

  function handleNodeEdit(e: CustomEvent<{ node: Node }>) {
    // Round 32: disabled, not removed — see src/config/features.ts.
    // Node code is written by Claude Code now, not hand-edited in-app.
    if (!ENABLE_CODE_EDITOR) return;
    const node = e.detail.node;
    if (node) {
      dockviewStore.openCodeEditor(node.id, node.type || 'Code');
    }
  }

  // Expose methods for parent container
  export function addNode(params: { type: string; category: string | null; customConfig?: { name: string; modulePath: string; baseClass: string; code: string } }) {
    if (canvasRef && canvasRef.addNode) {
      canvasRef.addNode(params);
    }
  }

  export function centerOnNodes() {
    if (canvasRef && canvasRef.centerOnNodes) {
      canvasRef.centerOnNodes();
    }
  }

  export function focusNode(target: string): boolean {
    return canvasRef?.focusNode ? canvasRef.focusNode(target) : false;
  }

  export function selectAll() {
    if (canvasRef && canvasRef.selectAll) {
      canvasRef.selectAll();
    }
  }

  export function deselectAll() {
    if (canvasRef && canvasRef.deselectAll) {
      canvasRef.deselectAll();
    }
  }

  export function deleteSelected() {
    if (canvasRef && canvasRef.deleteSelected) {
      canvasRef.deleteSelected();
    }
  }

  // Drag a node out of this panel (or Cmd-drag it) onto a Viewer to pin it.
  let detachShowInViewer: (() => void) | undefined;
  onDestroy(() => detachShowInViewer?.());

  onMount(() => {
    if (wrapperEl) {
      detachShowInViewer = attachShowInViewerDrag({ panel: wrapperEl, getGraph: () => graph });
    }

    // Listen for custom events from container
    wrapperEl?.addEventListener('addNode', ((e: CustomEvent) => {
      addNode(e.detail);
    }) as EventListener);

    wrapperEl?.addEventListener('centerOnNodes', () => {
      centerOnNodes();
    });

    wrapperEl?.addEventListener('focusNode', ((e: CustomEvent<{ target: string; result: { found: boolean } }>) => {
      e.detail.result.found = focusNode(e.detail.target);
    }) as EventListener);

    wrapperEl?.addEventListener('selectAll', () => {
      selectAll();
    });

    wrapperEl?.addEventListener('deselectAll', () => {
      deselectAll();
    });

    wrapperEl?.addEventListener('deleteSelected', () => {
      deleteSelected();
    });

    // Track panel resize
    if (panelApi) {
      const disposable = panelApi.onDidDimensionsChange?.((dimensions: { width: number; height: number }) => {
        width = dimensions.width;
        height = dimensions.height;
      });

      return () => {
        disposable?.dispose?.();
      };
    }
  });
</script>

<div class="panel-wrapper" bind:this={wrapperEl} data-panel-type="graph" data-window-id="graph">
  {#if graph}
    <Canvas
      bind:this={canvasRef}
      host={studioCanvasHost}
      {graph}
      {activeTool}
      {selectedNode}
      {selectedAnnotation}
      transform={canvasTransform}
      on:nodeSelect={handleNodeSelect}
      on:annotationSelect={handleAnnotationSelect}
      on:transformChange={handleTransformChange}
      on:openNodePanel={handleOpenNodePanelFromCanvas}
      on:nodeEdit={handleNodeEdit}
    />
  {:else}
    <div class="empty-state">Loading graph...</div>
  {/if}
</div>

<style>
  .panel-wrapper {
    width: 100%;
    height: 100%;
    overflow: hidden;
    position: relative;
  }

  .empty-state {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100%;
    color: var(--text-faintest);
    font-size: 14px;
  }
</style>
