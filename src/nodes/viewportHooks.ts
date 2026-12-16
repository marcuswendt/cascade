import type { ViewportHook } from '../../packages/contracts/src/index.js';
import type { Node } from './Node.js';

/**
 * The `viewport` export of each live node's module, for the Viewer to call.
 * Beside the node, not on it: it is code, so it never reaches the document.
 */
const hooks = new WeakMap<Node, ViewportHook>();
const listeners = new Set<(revision: number) => void>();
let revision = 0;

/** Record a compiled module's hook; anything but a function clears it, as when an edit removes the export. */
export function setViewportHook(node: Node, hook: unknown): void {
  if (hooks.get(node) === hook) return;
  if (typeof hook === 'function') hooks.set(node, hook as ViewportHook);
  else if (!hooks.delete(node)) return;
  revision += 1;
  listeners.forEach(listener => listener(revision));
}

export const viewportHookOf = (node: Node | null | undefined): ViewportHook | undefined => (node ? hooks.get(node) : undefined);

/** A Svelte store that ticks when any node gains or loses a hook: modules compile after their node exists. */
export const viewportHooksRevision = {
  subscribe(run: (revision: number) => void): () => void {
    listeners.add(run);
    run(revision);
    return () => { listeners.delete(run); };
  },
};
