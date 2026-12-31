/**
 * What nodes said with `context.warn` of the outputs they hold now. A cook hands
 * its notices to `Node.execute`, which keeps them as it publishes the values, so
 * a cook that was superseded or timed out leaves none. Never saved.
 */
import type { NodeLookup } from './graphHost.js';

/** What this file needs of a node. Structural, so Node can import it without a cycle. */
interface Speaker<N> {
  readonly error: Error | null;
  readonly inputs: readonly { readonly connections: readonly { readonly from: { readonly nodeId: string } }[] }[];
  children(): N[];
}

const kept = new WeakMap<object, readonly string[]>();

/** What a cook hands back: its notices by the node that said them, or null when it ran nothing and the old outputs stand. */
export class CookNotices<N = unknown> {
  constructor(readonly notices: ReadonlyMap<N, ReadonlySet<string>> | null) {}
}

/** @internal Replaces the notices of `nodes` with those of the cook they just had. */
export function keepNotices(nodes: readonly object[], cooked: unknown): void {
  const said = cooked instanceof CookNotices ? cooked.notices : undefined;
  if (said === null) return;
  for (const node of nodes) kept.set(node, [...said?.get(node) ?? []]);
}

/** What `node` said of its outputs, each message once. Nothing for a node that failed: its error is the news. */
export function noticesOf(node: { readonly error: Error | null }): readonly string[] {
  return node.error ? [] : kept.get(node) ?? [];
}

/** The nodes with notices among `viewed`, all that feeds it and what those contain, nearest first. */
export function speakersBehind<N extends Speaker<N>>(viewed: N, graph: NodeLookup<N>): N[] {
  const behind = new Set([viewed]);
  // A Set also visits what is added while it is read.
  for (const node of behind) {
    const sources = node.inputs.flatMap(port => port.connections.map(({ from }) => graph.getNode(from.nodeId)));
    for (const next of [...sources, ...node.children(), ...graph.loopBlocks?.bodies.get(node) ?? []]) {
      if (next && !('isAnnotation' in next)) behind.add(next);
    }
  }
  return [...behind].filter(node => noticesOf(node).length > 0);
}
