/**
 * Variadic fan-in for the canvas: when a wire lands on a variadic input
 * (`image_0`, `image_1`, ...) and other nodes or annotations are selected,
 * their first outputs are wired into the following ports of the same group.
 *
 * One implementation for both gestures, drag-to-connect and click-to-connect.
 */
import type { Graph } from '@/nodes/Graph';

export interface FanInSource {
  element: any;
  output: any;
}

/**
 * The selected nodes and annotations, other than the wire's source and target,
 * that have an output to contribute.
 */
export function collectFanInSources(
  graph: Graph,
  selectedNodes: Iterable<string>,
  selectedAnnotations: Iterable<string>,
  sourceId: string,
  targetId: string,
): FanInSource[] {
  const sources: FanInSource[] = [];
  for (const id of selectedNodes) {
    if (id === sourceId || id === targetId) continue;
    const node = graph.getNode(id);
    if (node && node.outputs.length > 0) sources.push({ element: node, output: node.outputs[0] });
  }
  for (const id of selectedAnnotations) {
    if (id === sourceId || id === targetId) continue;
    const ann = graph.getAnnotation(id) as any;
    if (ann && ann.outputs && ann.outputs.length > 0) sources.push({ element: ann, output: ann.outputs[0] });
  }
  return sources;
}

/**
 * Wire each source into the variadic port after `startPort`, syncing the
 * target's variadic ports so enough exist. A failed connection is logged and
 * skipped, the index does not advance.
 */
export function connectFanInSources(
  graph: Graph,
  target: any,
  startPort: { name: string },
  sources: FanInSource[],
): void {
  if (sources.length === 0) return;
  // "image_0" -> base "image", next index 1
  const match = startPort.name.match(/^(.+)_(\d+)$/);
  if (!match || !target.syncVariadicPorts) return;
  const baseName = match[1];
  let index = parseInt(match[2], 10) + 1;

  for (const { output } of sources) {
    target.syncVariadicPorts();
    const name = `${baseName}_${index}`;
    const find = () => target.inputs.find((p: any) => p.name === name && !p.options?.hidden);
    let nextPort = find();
    if (!nextPort) {
      target.syncVariadicPorts();
      nextPort = find();
    }
    if (!nextPort) continue;
    try {
      graph.connect(output, nextPort);
      index++;
    } catch (err) {
      console.warn('Failed to connect additional element:', err);
    }
  }
}
