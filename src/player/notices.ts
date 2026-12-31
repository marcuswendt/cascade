import { NOTICE_CODE } from '../../packages/runtime/src/pieceMemory.js';
import type { LoadedCascadeGraph } from '../../packages/runtime/src/types.js';

/** Prints what a node says of its result as `<node>: <message>`, once for as long as the graph is open. */
export function printNotices(graph: LoadedCascadeGraph): void {
  const said = new Set<string>();
  graph.subscribe((event) => {
    if (event.type !== 'diagnostic' || event.diagnostic.code !== NOTICE_CODE) return;
    const line = `${event.diagnostic.path}: ${event.diagnostic.message}`;
    if (said.has(line)) return;
    said.add(line);
    console.warn(line);
  });
}
