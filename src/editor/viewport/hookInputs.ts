import type { ViewportInput, ViewportInputs } from '../../../packages/contracts/src/index.js';
import type { Node } from '@/nodes/Node';

/** The graph upstream of a viewed node, as a viewport hook sees it. */
export interface HookSources {
  readonly inputs: ViewportInputs;
  /** Ids of every node in it. */
  readonly ids: ReadonlySet<string>;
  /** Which nodes there are and how they are wired. */
  readonly structure: string;
  /** Every prop value, in an order that holds while `structure` does. */
  readonly values: readonly unknown[];
}

type Port = Node['inputs'][number];

const moduleOf = (node: Node): string => (node as Node & { modulePath?: string }).modulePath ?? node.type;
const isCore = (node: Node, name: string) => node.type === name || node.type === `cascade.core.${name}`;

/** The node that makes what arrives at a port, through any subnet walls. Null when nothing does. */
function sourceOf(node: Node, port: Port | undefined, seen = new Set<Port>()): Node | null {
  const wire = port?.connections.slice(-1)[0];
  if (!port || !wire || seen.has(port)) return null;
  seen.add(port);
  // The graph a node sits in is protected on the class, but every host has getNode.
  const source = (node as unknown as { graph: { getNode(id: string): Node | null } }).graph.getNode(wire.from.nodeId);
  if (!source) return null;
  if (isCore(source, 'Input') && source.parent) {
    return sourceOf(source.parent, source.parent.inputs[Number(source.props.inputIndex?.value ?? 0)], seen);
  }
  if (isCore(source, 'Subnet')) {
    const index = source.outputs.findIndex(output => output.id === wire.from.portId), children = source.children();
    const end = children.filter(child => isCore(child, 'Output') && Number(child.props.outputIndex?.value ?? 0) === index).slice(-1)[0];
    // Without an Output node the subnet gives its first output from its cooking child.
    return end ? sourceOf(end, end.inputs[0], seen) : index === 0 ? children.find(child => child.cook) ?? null : null;
  }
  return source;
}

function propsOf(node: Node): Record<string, unknown> {
  return Object.fromEntries(node.parameters.map(({ name, value, promoted }) => {
    // As Node.param reads it: a wired parameter takes its pin's value.
    const pin = promoted ? node.inputs.find(port => port.name === name && port.connections.length > 0) : undefined;
    return [name, pin?.value ?? value];
  }));
}

export function hookSources(viewed: Node): HookSources {
  const done = new Map<string, ViewportInput>(), open = new Set<string>(), edges: unknown[] = [], values: unknown[] = [];
  const inputsOf = (node: Node): ViewportInputs => {
    open.add(node.id);
    const inputs: Record<string, ViewportInput> = {};
    for (const port of node.inputs) {
      const source = sourceOf(node, port);
      if (!source || open.has(source.id)) continue;
      let input = done.get(source.id);
      if (!input) {
        const props = propsOf(source);
        values.push(...Object.values(props));
        input = { nodeId: source.id, module: moduleOf(source), props, inputs: inputsOf(source), ...(source.bypass ? { bypassed: true as const } : {}) };
        done.set(source.id, input);
      }
      inputs[port.name] = input;
      edges.push([node.id, port.name, source.id, input.module, source.bypass, Object.keys(input.props).length]);
    }
    open.delete(node.id);
    return inputs;
  };
  const inputs = inputsOf(viewed);
  return { inputs, ids: new Set(done.keys()), structure: JSON.stringify(edges), values };
}
