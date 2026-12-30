/**
 * Studio's CanvasHost: binds @cascade/canvas to the .cascade document model,
 * Studio's stores and services, its renderers and its theme.
 *
 * GraphPanel passes it to <Canvas host>; it is also the default host, so a
 * NodeUI mounted on its own (tests) finds it too.
 */
import { get } from 'svelte/store';
import { annotationRegistry, setDefaultCanvasHost, type CanvasHost } from '@cascade/canvas';
import { Graph, type CanvasAnnotation } from '@/nodes/Graph';
import type { Node } from '@/nodes/Node';
import { shownValue } from '@/nodes/loopShown';
import type { Annotation } from '@/nodes/annotations/Annotation';
import { TextAnnotation } from '@/nodes/annotations/Text';
import type { Connection } from '@/types/node.types';
import { packagePathToType, getNodeClass, getNodeMetadata } from '@/utils/nodeTypeUtils';
import { loadEmbeddedModule, loadProjectModule } from '@/engine/nodeModuleLoader';
import { adaptModule } from '@/nodes/definition/projectDefinition';
import { getPortColor, DATA_TYPE_COLORS } from '@/utils/portColors';
import { studioMode } from './editorMode';
import { StudioGraphController } from './StudioGraphController';
import { addStartingNodes } from './startingNodes';
import { graphStructure } from './stores/graphStructure';
import { bumpNodeMotion, nodeMotion } from './stores/nodeMotion';
import { ensureNodePreviewSetting, nodePreviews } from './stores/nodePreview';
import { propUpdateCounters } from './stores/propUpdateStore';
import { runsOnByModule, iconByModule, shapeByModule, moduleName } from './stores/executionLocus';
import { recordSnapshotRevocable } from './stores/historyStore';
import { noteCanvasEdit } from './stores/canvasEdits';
import { setSelectedNodeIds } from './stores/selectionStore';
import { ownsKeyboard } from './panelScope';
import { readCascadeClipboard, writeCascadeClipboard } from './clipboard';
import { markdownRenderer } from './utils/lazyMarkdown';
import { getNodeIcon } from './nodeTemplates';
import { bundleFacts, declaredBundleFields, geometryFacts } from './components/typePresentation';
import Icon from './Icon.svelte';
import LoopTint from './components/LoopTint.svelte';
import CoreValue from './components/CoreValue.svelte';
// Direct module, not the './dockview' barrel: the barrel also exports
// DockviewContainer, which renders GraphPanel, which renders the canvas.
import { dockviewStore } from './dockview/dockview-store.svelte';

// Distinct names: inside the augmentation, `Graph` etc. would resolve to the
// package's own aliases and reference themselves.
type StudioGraph = Graph;
type StudioNode = Node;
type StudioAnnotation = Annotation;
type StudioCanvasAnnotation = CanvasAnnotation;
type StudioConnection = Connection;

declare module '@cascade/canvas/types' {
  interface CanvasTypes {
    graph: StudioGraph;
    node: StudioNode;
    annotation: StudioAnnotation;
    canvasAnnotation: StudioCanvasAnnotation;
    connection: StudioConnection;
    controller: StudioGraphController;
  }
}

export const studioCanvasHost: CanvasHost = {
  createGraph: () => new Graph(),
  createController: (getGraph) => new StudioGraphController(getGraph),
  recordHistory: (...state) => {
    const revokeStep = recordSnapshotRevocable(...state), revokeEdit = noteCanvasEdit();
    return () => { revokeStep(); revokeEdit(); };
  },
  nodeAdded: addStartingNodes,
  setSelectedNodeIds,
  isSuspended: () => get(studioMode) === 'editor',
  ownsKeyboard: (scope) => ownsKeyboard(scope),
  clipboard: { read: readCascadeClipboard, write: writeCascadeClipboard },
  openCodeEditor: (nodeId, title) => dockviewStore.openCodeEditor(nodeId, title),
  isTextAnnotation: (annotation) => annotation instanceof TextAnnotation,
  nodeModules: { packagePathToType, getNodeClass, loadEmbeddedModule, loadProjectModule, adaptModule },
  stores: { graphStructure, nodePreviews, ensureNodePreviewSetting, propUpdateCounters, nodeMotion, bumpNodeMotion },
  markdown: markdownRenderer,
  nodeBadge: {
    runsOnByModule, iconByModule, shapeByModule, moduleName, getNodeIcon,
    getNodeShape: (type) => getNodeMetadata(type)?.shape,
  },
  portFacts: { bundleFacts, declaredBundleFields, geometryFacts, shownValue: shownValue as NonNullable<CanvasHost['portFacts']['shownValue']> },
  theme: { getPortColor, dataTypeColors: DATA_TYPE_COLORS },
  renderers: { icon: Icon, preview: CoreValue, behind: LoopTint, annotations: annotationRegistry },
};

setDefaultCanvasHost(studioCanvasHost);
