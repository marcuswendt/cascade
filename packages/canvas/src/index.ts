/**
 * @cascade/canvas: the node-graph canvas, independent of the app around it.
 *
 * Mount <Canvas> with a CanvasHost (./host) that binds it to a .cascade
 * document, the app's stores and services, its renderers and its theme.
 * Bind the document types by augmenting `CanvasTypes` (./types).
 */
export { default as Canvas } from './Canvas.svelte';
export { default as NodeUI } from './NodeUI.svelte';
export { annotationRegistry } from './annotations';
export {
  CANVAS_HOST_CONTEXT,
  defaultCanvasHost,
  getCanvasHost,
  setDefaultCanvasHost,
  type AnyComponent,
  type CanvasHost,
  type CanvasNodeBadge,
  type CanvasNodeModules,
  type CanvasPortFacts,
  type CanvasRenderers,
  type CanvasTheme,
  type RunsOn,
} from './host';
export type { CanvasTypes } from './types';
export { clampToViewport } from './menuPlacement';
