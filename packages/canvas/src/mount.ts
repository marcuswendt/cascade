/**
 * Mount the canvas without Svelte markup: for a host that is not a Svelte app
 * (Cairn's Canvas tab), or one that wants a handle rather than a component.
 *
 *   const view = mountCanvas(el, { host, graph, readOnly: true });
 *   view.fitView(); view.focus('thread-1'); view.setTheme({ 'surface-void': '#101010' });
 *   view.destroy();
 *
 * `renderers` and `theme` here override the host's own, so one host can serve
 * canvases that look different.
 */
import { mount, unmount } from 'svelte';
import Canvas from './Canvas.svelte';
import { withOverrides, type CanvasHost, type CanvasRenderers, type CanvasTheme } from './host';
import type { Graph } from './types';

export interface MountCanvasOptions {
  host: CanvasHost;
  /** The document to draw; the host's empty graph when omitted. */
  graph?: Graph;
  renderers?: Partial<CanvasRenderers>;
  theme?: Partial<CanvasTheme>;
  /** Look, pan, zoom and select only. */
  readOnly?: boolean;
}

export interface MountedCanvas {
  /** Frame every node and annotation. */
  fitView(): void;
  /** Frame one element by id or path; false when there is none. */
  focus(id: string): boolean;
  /** Replace the theme tokens (CanvasTheme.tokens). */
  setTheme(tokens: Record<string, string> | undefined): void;
  destroy(): void;
}

interface CanvasExports {
  centerOnNodes(): void;
  focusNode(target: string): boolean;
  setTheme(tokens: Record<string, string> | undefined): void;
}

export function mountCanvas(target: HTMLElement, options: MountCanvasOptions): MountedCanvas {
  const props: Record<string, unknown> = { host: withOverrides(options.host, options), readOnly: options.readOnly ?? false };
  if (options.graph) props.graph = options.graph;
  // biome-ignore lint/suspicious/noExplicitAny: the legacy component's exports are not in its type
  const canvas = mount(Canvas as any, { target, props }) as unknown as CanvasExports;
  return {
    fitView: () => canvas.centerOnNodes(),
    focus: (id) => canvas.focusNode(id),
    setTheme: (tokens) => canvas.setTheme(tokens),
    destroy: () => void unmount(canvas as never),
  };
}
