<script lang="ts">
  import type { CascadePanelParams } from '../dockview/types';
  import type { Graph, CanvasAnnotation } from '@/nodes/Graph';
  import type { Node } from '@/nodes/Node';
  import InspectorStack from '../InspectorStack.svelte';
  import { sharedContextStore, panelLockStore } from '../dockview/renderer';
  import { selectedNodeIds, selectedNodesOf } from '../stores/selectionStore';

  export let panelId: string;
  export let panelApi: any;

  // Props from shared context
  export let graph: Graph | undefined = undefined;
  export let selectedNode: Node | null = null;
  export let selectedAnnotation: string | null = null;
  export let onRecordHistory: (() => void) | undefined = undefined;
  export let onPanelAction: ((action: string, nodeId: string) => void) | undefined = undefined;

  // The node/annotation to actually display (locked or selected)
  $: lockState = $panelLockStore.get(panelId);
  $: isLocked = lockState?.isLocked ?? false;
  $: displayNode = isLocked ? lockState?.lockedNode : selectedNode;
  $: displayAnnotationId = isLocked ? lockState?.lockedAnnotationId : selectedAnnotation;

  /**
   * A locked panel is pinned to the one node it was locked on, so it never
   * follows the selection. Otherwise show every selected node, in canvas order.
   */
  $: displayNodes = isLocked
    ? (displayNode ? [displayNode] : [])
    : selectedNodesOf(graph ?? null, $selectedNodeIds, selectedNode);

  // Get annotation object from ID
  let annotation: CanvasAnnotation | null = null;

  // Subscribe to context store for reactive updates
  $: if ($sharedContextStore) {
    graph = $sharedContextStore.graph;
    selectedNode = $sharedContextStore.selectedNode;
    selectedAnnotation = $sharedContextStore.selectedAnnotation;
    onRecordHistory = $sharedContextStore.onRecordHistory;
    onPanelAction = $sharedContextStore.onPanelAction;
  }

  // Get annotation when displayAnnotationId changes
  $: {
    if (graph && displayAnnotationId) {
      annotation = graph.getAnnotation(displayAnnotationId);
    } else {
      annotation = null;
    }
  }

  // Update panel title when display node changes
  $: {
    if (panelApi?.setTitle) {
      const lockPrefix = isLocked ? '~ ' : '';
      if (displayNodes.length > 1) {
        // A list of ids would not fit the tab, and the count is the thing that
        // actually changed.
        panelApi.setTitle(`${lockPrefix}Parameters: ${displayNodes.length} nodes`);
      } else if (displayNodes.length === 1) {
        panelApi.setTitle(`${lockPrefix}Parameters: ${displayNodes[0].id}`);
      } else if (annotation) {
        panelApi.setTitle(`${lockPrefix}Parameters: ${annotation.type}`);
      } else {
        panelApi.setTitle(`${lockPrefix}Parameters`);
      }
    }
  }
</script>

<div class="panel-wrapper">
  <InspectorStack
    nodes={displayNodes}
    {annotation}
    graph={graph ?? null}
    position="right"
    skipAnimation={true}
    {onRecordHistory}
    onAction={onPanelAction}
    onAnnotationEdited={() => sharedContextStore.update(context => context && { ...context })}
  />
</div>

<style>
  .panel-wrapper {
    width: 100%;
    height: 100%;
    overflow: auto;
    background: var(--surface-panel);
  }
</style>
