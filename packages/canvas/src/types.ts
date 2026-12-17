/**
 * The document types the canvas draws, named by the host.
 *
 * The canvas never imports the app's document model. A host binds the real
 * classes by augmenting `CanvasTypes`:
 *
 *   declare module '@cascade/canvas/types' {
 *     interface CanvasTypes { graph: Graph; node: Node; ... }
 *   }
 *
 * Studio does this in src/editor/canvasHost.ts. Without a binding each name
 * falls back to `any`, so the package still compiles on its own.
 */

// biome-ignore lint/suspicious/noEmptyInterface: augmented by the host
export interface CanvasTypes {}

type Bound<K extends string> = K extends keyof CanvasTypes ? CanvasTypes[K] : any;

/** The .cascade document: nodes, connections, annotations, scheduler. */
export type Graph = Bound<'graph'>;
/** A node in the document. */
export type Node = Bound<'node'>;
/** An annotation (text, image, group, line, polyline); extends Node. */
export type Annotation = Bound<'annotation'>;
/** Any element the canvas lays out in the annotation layer. */
export type CanvasAnnotation = Bound<'canvasAnnotation'>;
/** A wire between two ports. */
export type Connection = Bound<'connection'>;
/** The host's mutation surface for the document (Studio: StudioGraphController). */
export type CanvasController = Bound<'controller'>;

/**
 * The Link module on a line annotation. Mirrors `CascadeDocumentLink` in
 * packages/contracts/src/link.ts (the saved form), which the canvas cannot
 * import; tests/canvas-link.test.ts checks the two stay the same shape.
 */
export type LinkMark = 'open' | 'picked' | 'dropped';
export interface LineLink {
  /** Element id (node or annotation) the start follows; drawn `position` when unset. */
  readonly from?: string;
  /** Element id the end follows; drawn `endPosition` when unset. */
  readonly to?: string;
  readonly label?: string;
  /** `open` when absent. */
  readonly mark?: LinkMark;
}
