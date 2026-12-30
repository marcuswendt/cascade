/**
 * Completing a dragged wire on a port: which input port it lands on, and the
 * connection itself including the subnet's auto-created Input.
 */
import type { Graph, Node } from '../types';

const visibleVariadicPorts = (element: any, base: string) =>
  element.inputs.filter((p: any) => p.variadic && p.name.startsWith(`${base}_`) && !p.options?.hidden);

/**
 * The input port a wire dropped on `toPortId` lands on. A variadic group takes
 * its first unconnected port, growing the group when all are taken, and falls
 * back to the port that was hit.
 */
export function pickDropPort(toElement: any, toPortId: string, variadicBase: string | null): any {
  if (!variadicBase) return toElement.inputs.find((p: any) => p.id === toPortId);

  let toPort = visibleVariadicPorts(toElement, variadicBase).find((p: any) => p.connections.length === 0);
  if (!toPort && toElement.syncVariadicPorts) {
    toElement.syncVariadicPorts();
    toPort = visibleVariadicPorts(toElement, variadicBase).find((p: any) => p.connections.length === 0);
  }
  return toPort ?? toElement.inputs.find((p: any) => p.id === toPortId);
}

/**
 * Make the primary connection. Into a subnet, an Input node is created inside
 * it first and numbered after the Inputs it already has. From a subnet,
 * SubnetNode.update() handles its output, so this is a plain connect. A loop
 * (Feedback, For Each) has fixed ports, so a wire into it is plain too.
 */
export function connectDroppedWire(
  graph: Graph,
  toElement: any,
  fromPort: any,
  toPort: any,
  addChildToNetwork: (parent: Node, child: Node) => void,
): void {
  if (toElement.isNetwork?.() && !['feedback', 'foreach'].includes(toElement.declaredContainer)) {
    const inputsOf = () => toElement.children().filter((n: Node) => n.type === 'Input');
    const inputNode = graph.addNode('cascade.core.Input', {
      x: -200,
      y: (toElement.children().length - inputsOf().length) * 80,
    });
    inputNode.id = graph.generateUniqueNodeId('input');
    addChildToNetwork(toElement, inputNode);

    // -1 because the new Input is already counted
    if (inputNode.props.inputIndex) inputNode.updateProp('inputIndex', inputsOf().length - 1);

    graph.connect(fromPort, toPort);
    graph.nodes = [...graph.nodes]; // graph reactivity
    return;
  }
  graph.connect(fromPort, toPort);
}
