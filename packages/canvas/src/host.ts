/**
 * CanvasHost: everything the canvas needs from the app around it.
 *
 * The canvas draws and edits a .cascade document but owns none of the app:
 * history, selection, clipboard, keyboard focus, node modules, the code
 * editor and the shared stores all come through this one object. The host
 * also chooses the renderers (node body, value preview, icon, annotations)
 * and the theme (port and wire colours).
 *
 * Hand it to <Canvas host={...}> or set it once with `setDefaultCanvasHost`.
 * Canvas puts it in context, so NodeUI and the annotation components read
 * the same host. The host is read at mount; swapping it later has no effect.
 */
import { getContext } from 'svelte';
import type { Component } from 'svelte';
import type { Readable } from 'svelte/store';
import type { CanvasController, Graph, Node } from './types';

// biome-ignore lint/suspicious/noExplicitAny: renderers are any Svelte component
export type AnyComponent = Component<any> | any;

/** Where a node's module runs, shown as a badge on the node. */
export type RunsOn = 'portable' | 'server' | 'browser';

/** Port and wire colours, and the tokens the canvas is drawn with. */
export interface CanvasTheme {
  getPortColor(port: unknown): string;
  /** Colours by data type; `any` and `inactive` are read for wires. */
  dataTypeColors: Record<string, string>;
  /**
   * CSS custom properties set on the canvas root, named as in Studio's
   * theme.css without the leading `--` (`surface-void`, `text-bright`,
   * `graph-node-opacity-stale`). Unset tokens inherit from the page, so a host
   * that loads theme.css (Studio) passes none.
   */
  tokens?: Record<string, string>;
}

/** The inline style that sets theme tokens as CSS custom properties. */
export function themeStyle(tokens: Record<string, string> | undefined): string {
  if (!tokens) return '';
  return Object.entries(tokens)
    .filter(([name, value]) => /^[a-z0-9-]+$/i.test(name) && !/[;{}]/.test(value))
    .map(([name, value]) => `--${name}: ${value}`)
    .join('; ');
}

/** Swappable pieces of the canvas's presentation. */
export interface CanvasRenderers {
  /** The node body; defaults to the package's NodeUI. */
  node?: AnyComponent;
  /**
   * Node bodies by node type (`cascade.core.Thread`, `project.Card`). A type
   * not listed draws with `node`. A renderer takes NodeUI's props and
   * dispatches its events.
   */
  nodes?: Record<string, AnyComponent>;
  /** A port value preview inside a node body. */
  preview: AnyComponent;
  /** An icon by name: props { name, size, strokeWidth }. */
  icon: AnyComponent;
  /**
   * Drawn behind the wires and nodes, in graph coordinates; never takes the
   * pointer. Props: { graph, positions, sizeOf, revision }: where each node on
   * this level is (a new Map when one moves), its measured size by id, and a
   * count that rises when a size was measured again.
   */
  behind?: AnyComponent;
  /** Annotation components by annotation type; defaults to the package's registry. */
  annotations?: Map<string, AnyComponent>;
}

/** The body for a node of `type`: its own renderer, else the host's default, else `fallback`. */
export function nodeRendererFor(renderers: CanvasRenderers, type: string | undefined, fallback: AnyComponent): AnyComponent {
  return (type && renderers.nodes?.[type]) || renderers.node || fallback;
}

/**
 * Keys that change the document, which a read-only canvas ignores: delete,
 * cut, paste, duplicate, collapse or extract a subnet, and the bare C (cook)
 * and B (bypass) toggles. Navigation, zoom, select and copy still work.
 */
export function isEditKey(e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey'>): boolean {
  const mod = e.metaKey || e.ctrlKey;
  if (e.key === 'Delete' || e.key === 'Backspace') return true;
  if (mod) return ['x', 'v', 'd', 'g', 'G'].includes(e.key);
  return !e.altKey && (e.key === 'c' || e.key === 'b');
}

/** The host with `renderers` and `theme` overridden for one mount, others kept. */
export function withOverrides(
  host: CanvasHost,
  options: { renderers?: Partial<CanvasRenderers>; theme?: Partial<CanvasTheme> },
): CanvasHost {
  if (!options.renderers && !options.theme) return host;
  return {
    ...host,
    renderers: { ...host.renderers, ...options.renderers },
    theme: { ...host.theme, ...options.theme },
  };
}

/** Loading and compiling node modules for a freshly added node. */
export interface CanvasNodeModules {
  packagePathToType(type: string): string;
  getNodeClass(type: string): unknown;
  loadEmbeddedModule(code: string): Promise<unknown>;
  loadProjectModule(type: string): Promise<unknown>;
  adaptModule(node: Node, type: string, compiled: unknown): Parameters<Node['setFunction']>[0];
}

/** Facts shown on hover for bundle and geometry values. */
export interface CanvasPortFacts {
  bundleFacts(value: unknown, declared: unknown): string[];
  declaredBundleFields(port: unknown, node?: unknown): unknown;
  geometryFacts(value: unknown): string[];
  /** The value to describe for a port, when it is not the port's own (a chosen piece of a loop). */
  shownValue?(node: unknown, port: unknown): unknown;
}

/** Per-node badge: where the module runs and its icon. */
export interface CanvasNodeBadge {
  runsOnByModule: Readable<Record<string, RunsOn>>;
  iconByModule: Readable<Record<string, string>>;
  moduleName(modulePath: string | undefined | null): string | null;
  getNodeIcon(type: string): string;
  /** Declared outline per project module, and for a built-in type. A host
   *  without them draws every node as the plain box. */
  shapeByModule?: Readable<Record<string, string>>;
  getNodeShape?(type: string): string | undefined;
}

export interface CanvasHost {
  /** An empty document, for a canvas mounted before one is loaded. */
  createGraph(): Graph;
  /** The host's mutation surface over the current document. */
  createController(getGraph: () => Graph): CanvasController;
  /** Record an undo step for the document as it is now. May return a way to take that step back, for a press that turns out to be a click. */
  recordHistory(graph: Graph, selectedNodeId: string | null, selectedAnnotation: string | null): (() => void) | void;
  /** Add what a node just put on the canvas starts with. Same undo step, before the selection is wired in. */
  nodeAdded?(graph: Graph, node: Node, type: string): void;
  /** Publish the canvas selection to the rest of the app. */
  setSelectedNodeIds(ids: string[]): void;
  /** True while the canvas is mounted but hidden (keyboard goes elsewhere). */
  isSuspended(): boolean;
  /** Whether the named keyboard scope currently owns key events. */
  ownsKeyboard(scope: string): boolean;
  clipboard: {
    read(): Promise<string>;
    write(text: string): Promise<boolean>;
  };
  /** Open the code editor for a custom node. */
  openCodeEditor(nodeId: string, title: string): void;
  /** Text annotations edit in place; the canvas asks before it starts editing. */
  isTextAnnotation(annotation: unknown): boolean;
  nodeModules: CanvasNodeModules;
  stores: {
    /** Bumped when ports or nodes appear without a new node array. */
    graphStructure: Readable<number>;
    /** Whether nodes show value previews. */
    nodePreviews: Readable<boolean>;
    ensureNodePreviewSetting(): Promise<void>;
    /** Per-node prop update counters (node id -> count). */
    propUpdateCounters: Readable<Map<string, number>>;
    /** Per-node motion counter, bumped when a node moves. */
    nodeMotion(id: string): Readable<number>;
    bumpNodeMotion(ids: Iterable<string>): void;
  };
  /** Rendered markdown for text annotations, null until the renderer loads. */
  markdown: Readable<((source: string | null | undefined) => string) | null>;
  nodeBadge: CanvasNodeBadge;
  portFacts: CanvasPortFacts;
  theme: CanvasTheme;
  renderers: CanvasRenderers;
}

export const CANVAS_HOST_CONTEXT = Symbol('canvasHost');

let defaultHost: CanvasHost | null = null;

/** The host used when no <Canvas host> or context provides one. */
export function setDefaultCanvasHost(host: CanvasHost): void {
  defaultHost = host;
}

/** The host from context, else the default. Call during component init. */
export function getCanvasHost(): CanvasHost {
  const host = getContext<CanvasHost | undefined>(CANVAS_HOST_CONTEXT) ?? defaultHost;
  if (!host) throw new Error('@cascade/canvas: no CanvasHost. Pass <Canvas host> or call setDefaultCanvasHost.');
  return host;
}

/** The default host outside component init (plain modules). */
export function defaultCanvasHost(): CanvasHost {
  if (!defaultHost) throw new Error('@cascade/canvas: no default CanvasHost set.');
  return defaultHost;
}
