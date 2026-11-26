/**
 * Collapse nodes into a subnet (Cmd+G) and the inverse, extract and delete.
 *
 * Graph edits only. Canvas supplies the graph, the current network and the
 * history/refresh hooks, then updates its own selection from the result.
 */
import type { Graph } from '@/nodes/Graph';
import type { Node } from '@/nodes/Node';
import type { StudioGraphController } from '../StudioGraphController';

export interface SubnetContext {
  graph: Graph;
  studioGraph: StudioGraphController;
  currentNetwork: Node | null;
  addChildToNetwork: (parent: Node, child: Node) => void;
}

/** Collapse `nodesToCollapse` into a new Subnet; returns it. */
export function collapseNodesIntoSubnet(ctx: SubnetContext, nodesToCollapse: Node[]): Node {
  const { graph, studioGraph, currentNetwork, addChildToNetwork } = ctx;
  const nodeIdsToCollapse = new Set(nodesToCollapse.map(n => n.id));

  // Bounding box of the selection positions the subnet
  const bounds = {
    minX: Math.min(...nodesToCollapse.map(n => n.position.x)),
    minY: Math.min(...nodesToCollapse.map(n => n.position.y)),
    maxX: Math.max(...nodesToCollapse.map(n => n.position.x)),
    maxY: Math.max(...nodesToCollapse.map(n => n.position.y))
  };

  // Connections crossing the boundary
  const incomingConnections: { conn: any; targetNode: Node; targetPort: any }[] = [];
  const outgoingConnections: { conn: any; sourceNode: Node; sourcePort: any; targetNode: Node; targetPort: any }[] = [];

  graph.connections.forEach(conn => {
    const fromInside = nodeIdsToCollapse.has(conn.from.nodeId);
    const toInside = nodeIdsToCollapse.has(conn.to.nodeId);

    if (!fromInside && toInside) {
      const targetNode = graph.getNode(conn.to.nodeId);
      const targetPort = targetNode?.inputs.find(p => p.id === conn.to.portId);
      if (targetNode && targetPort) incomingConnections.push({ conn, targetNode, targetPort });
    } else if (fromInside && !toInside) {
      const sourceNode = graph.getNode(conn.from.nodeId);
      const sourcePort = sourceNode?.outputs.find(p => p.id === conn.from.portId);
      const targetNode = graph.getNode(conn.to.nodeId);
      const targetPort = targetNode?.inputs.find(p => p.id === conn.to.portId);
      if (sourceNode && sourcePort && targetNode && targetPort) {
        outgoingConnections.push({ conn, sourceNode, sourcePort, targetNode, targetPort });
      }
    }
  });

  // The subnet sits at the centre of the selection, in the current network
  const subnet = graph.addNode('Subnet', {
    x: (bounds.minX + bounds.maxX) / 2,
    y: (bounds.minY + bounds.maxY) / 2
  });
  if (currentNetwork) addChildToNetwork(currentNetwork, subnet);

  // Move the nodes in, positions relative to the subnet centre
  nodesToCollapse.forEach(node => {
    node.position = {
      x: node.position.x - subnet.position.x,
      y: node.position.y - subnet.position.y
    };
    addChildToNetwork(subnet, node);
  });

  // Incoming connections: an Input node inside the subnet each
  incomingConnections.forEach((incoming, index) => {
    const inputNode = graph.addNode('Input', {
      x: bounds.minX - subnet.position.x - 150,
      y: bounds.minY - subnet.position.y + (index * 80)
    });
    addChildToNetwork(subnet, inputNode);
    if (inputNode.props.inputIndex) inputNode.updateProp('inputIndex', index);

    graph.disconnect(incoming.conn.id);

    // Input node's output feeds the original target inside the subnet
    const inputNodeOutput = inputNode.outputs[0];
    if (inputNodeOutput && incoming.targetPort) graph.connect(inputNodeOutput, incoming.targetPort);
  });

  // Wire the first external source to the subnet's default input. More than
  // one incoming connection would need more input ports.
  if (incomingConnections.length > 0) {
    const first = incomingConnections[0];
    const externalSourcePort = graph.getNode(first.conn.from.nodeId)?.outputs.find(p => p.id === first.conn.from.portId);
    if (externalSourcePort && subnet.inputs[0]) graph.connect(externalSourcePort, subnet.inputs[0]);
  }

  // The cooking node: the source of the first outgoing wire, else the last node
  if (outgoingConnections.length > 0) {
    outgoingConnections[0].sourceNode.setCook(true);
  } else if (nodesToCollapse.length > 0) {
    nodesToCollapse[nodesToCollapse.length - 1].setCook(true);
  }

  // Outgoing wires now leave from the subnet's output
  outgoingConnections.forEach(outgoing => {
    graph.disconnect(outgoing.conn.id);
    const subnetOutput = subnet.outputs[0];
    if (subnetOutput && outgoing.targetPort) graph.connect(subnetOutput, outgoing.targetPort);
  });

  studioGraph.refresh({ nodes: true, connections: true });
  return subnet;
}

/**
 * Move a subnet's contents out to its parent, rewire through, delete the
 * subnet and its Input/Output nodes. Returns the extracted nodes, or null when
 * there was nothing to extract. The caller records history first.
 */
export function extractSubnetContents(ctx: SubnetContext, subnetNode: Node): Node[] | null {
  const { graph, studioGraph } = ctx;
  const children = [...subnetNode.children()];
  const subnetParent = subnetNode.parent;

  // Input and Output nodes are deleted, not extracted
  const inputNodes = children.filter(n => n.type === 'Input');
  const outputNodes = children.filter(n => n.type === 'Output');
  const regularNodes = children.filter(n => n.type !== 'Input' && n.type !== 'Output');
  if (regularNodes.length === 0) return null;

  // Wires into the subnet from outside, with the input port index (they feed Input nodes)
  const subnetInputConnections: { conn: any; inputIndex: number }[] = [];
  graph.connections.forEach(conn => {
    if (conn.to.nodeId !== subnetNode.id) return;
    const portIndex = subnetNode.inputs.findIndex(p => p.id === conn.to.portId);
    if (portIndex !== -1) subnetInputConnections.push({ conn, inputIndex: portIndex });
  });

  // Wires out of the subnet to outside
  const subnetOutputConnections: { conn: any; outputIndex: number }[] = [];
  graph.connections.forEach(conn => {
    if (conn.from.nodeId !== subnetNode.id) return;
    const portIndex = subnetNode.outputs.findIndex(p => p.id === conn.from.portId);
    if (portIndex !== -1) subnetOutputConnections.push({ conn, outputIndex: portIndex });
  });

  // inputIndex -> the ports its Input nodes feed inside
  const inputToInternalTarget = new Map<number, { node: Node; port: any }[]>();
  inputNodes.forEach(inputNode => {
    const inputIndex = inputNode.evalParm('inputIndex') ?? 0;
    const targets: { node: Node; port: any }[] = [];
    graph.connections.forEach(conn => {
      if (conn.from.nodeId !== inputNode.id) return;
      const targetNode = graph.getNode(conn.to.nodeId);
      const targetPort = targetNode?.inputs.find(p => p.id === conn.to.portId);
      if (targetNode && targetPort) targets.push({ node: targetNode, port: targetPort });
    });
    if (!inputToInternalTarget.has(inputIndex)) inputToInternalTarget.set(inputIndex, []);
    inputToInternalTarget.get(inputIndex)!.push(...targets);
  });

  // The output source: what feeds the Output node, else the cooking node
  let outputSourcePort: any = null;
  const cookingNode = subnetNode.children().find(n => n.cook);
  const outputNode = outputNodes[0];
  if (outputNode) {
    graph.connections.forEach(conn => {
      if (conn.to.nodeId !== outputNode.id) return;
      const sourcePort = graph.getNode(conn.from.nodeId)?.outputs.find(p => p.id === conn.from.portId);
      if (sourcePort) outputSourcePort = sourcePort;
    });
  } else if (cookingNode) {
    outputSourcePort = cookingNode.outputs[0];
  }

  // Regular nodes go to the subnet's parent, back in world coordinates
  regularNodes.forEach(node => {
    node.position = {
      x: node.position.x + subnetNode.position.x,
      y: node.position.y + subnetNode.position.y
    };
    graph.reparentElement(node, subnetParent);
  });

  // Delete the Input/Output nodes and their connections
  [...inputNodes, ...outputNodes].forEach(node => {
    graph.connections
      .filter(conn => conn.from.nodeId === node.id || conn.to.nodeId === node.id)
      .forEach(conn => graph.disconnect(conn.id));
    graph.removeNode(node.id);
  });

  // External sources feed the internal targets directly
  subnetInputConnections.forEach(({ conn, inputIndex }) => {
    const targets = inputToInternalTarget.get(inputIndex) || [];
    const sourcePort = graph.getNode(conn.from.nodeId)?.outputs.find(p => p.id === conn.from.portId);
    graph.disconnect(conn.id);
    if (sourcePort) targets.forEach(({ port }) => graph.connect(sourcePort, port));
  });

  // The subnet's output wires now leave from the extracted output source
  subnetOutputConnections.forEach(({ conn }) => {
    const targetPort = graph.getNode(conn.to.nodeId)?.inputs.find(p => p.id === conn.to.portId);
    graph.disconnect(conn.id);
    if (outputSourcePort && targetPort) graph.connect(outputSourcePort, targetPort);
  });

  // Anything still on the subnet goes, then the subnet
  graph.connections
    .filter(conn => conn.from.nodeId === subnetNode.id || conn.to.nodeId === subnetNode.id)
    .forEach(conn => graph.disconnect(conn.id));
  graph.removeNode(subnetNode.id);

  studioGraph.refresh({ nodes: true, connections: true });
  return regularNodes;
}
