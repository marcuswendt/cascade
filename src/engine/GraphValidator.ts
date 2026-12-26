import { leavesForEach } from '../../packages/runtime/src/edit/leavesForEach.js';
import type { GraphHost } from '../nodes/graphHost.js';
import type { Node } from '../nodes/Node.js';
import { forEachLeft, loopAbove, loopMembers, loopOwner, orderedEnds, orderedNeighbours, readBlocks } from '../nodes/loopBoxes.js';

export interface ValidationError {
  type: 'cycle' | 'invalid_connection' | 'orphaned_node' | 'invalid_entry_point';
  message: string;
  nodeIds?: string[];
  connectionId?: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: ValidationError[];
  warnings: ValidationError[];
}

/**
 * Graph validator for detecting cycles, invalid connections, and other graph problems.
 *
 * A loop box cooks its contents, so a wire into or out of one orders the box,
 * not the node inside it; see `orderedEnds`.
 */
export class GraphValidator {
  /**
   * Detect cycles in the graph using DFS
   * Returns array of node IDs involved in cycles
   */
  static detectCycles(graph: GraphHost<Node>): string[][] {
    const cycles: string[][] = [];
    const visited = new Set<string>();
    const recStack = new Set<string>();
    const path: string[] = [];

    const dfs = (nodeId: string): boolean => {
      if (recStack.has(nodeId)) {
        // Found a cycle - extract the cycle path
        const cycleStart = path.indexOf(nodeId);
        if (cycleStart !== -1) {
          cycles.push([...path.slice(cycleStart), nodeId]);
        }
        return true;
      }

      if (visited.has(nodeId)) {
        return false;
      }

      visited.add(nodeId);
      recStack.add(nodeId);
      path.push(nodeId);

      const node = graph.getNode(nodeId);
      if (node) {
        // Check all downstream nodes (outputs -> inputs)
        for (const next of orderedNeighbours(graph, node, 'downstream')) dfs(next.id);
      }

      recStack.delete(nodeId);
      path.pop();
      return false;
    };

    // Check all nodes (filter elements by type)
    const nodes = graph.nodes;
    for (const node of nodes) {
      if (!visited.has(node.id)) {
        dfs(node.id);
      }
    }

    return cycles;
  }

  /**
   * Check if adding a connection would create a cycle. Judged by the loop
   * blocks the graph would have with it: the wire that puts a chain in a block
   * is no cycle, though the chain already leads to the Loop End.
   */
  static wouldCreateCycle(
    graph: GraphHost<Node>,
    fromNodeId: string,
    toNodeId: string,
    toPortId = ''
  ): boolean {
    // If connecting to the same node, it's a self-loop (cycle)
    if (fromNodeId === toNodeId) {
      return true;
    }

    const from = graph.getNode(fromNodeId);
    const to = graph.getNode(toNodeId);
    if (!from || !to) return false;
    const port = to.inputs.find(input => input.id === toPortId);
    const blocks = graph.loopBlocks && readBlocks<Node>(graph, [
      ...graph.connections.filter(wire => !port || port.variadic || wire.to.portId !== toPortId),
      { from: { nodeId: fromNodeId, portId: '' }, to: { nodeId: toNodeId, portId: toPortId }, type: port?.portType ?? 'param' },
    ]);
    const ends = orderedEnds<Node>(from, to, blocks);
    if (!ends) return false;
    const [source, target] = ends;
    if (source === target) return true;

    // Check if there's already a path from toNode to fromNode
    // If so, adding this connection would create a cycle
    const visited = new Set<string>();
    
    const hasPath = (startId: string, targetId: string): boolean => {
      if (startId === targetId) return true;
      if (visited.has(startId)) return false;
      
      visited.add(startId);
      const node = graph.getNode(startId);
      if (!node) return false;

      return orderedNeighbours(graph, node, 'downstream', blocks).some(next => hasPath(next.id, targetId));
    };

    return hasPath(target.id, source.id);
  }

  /**
   * Perform topological sort of nodes
   * Returns sorted node IDs, or throws if cycles exist
   */
  static topologicalSort(graph: GraphHost<Node>): string[] {
    const cycles = this.detectCycles(graph);
    if (cycles.length > 0) {
      throw new Error(
        `Graph contains cycles: ${cycles.map(c => c.join(' -> ')).join(', ')}`
      );
    }

    const sorted: string[] = [];
    const visited = new Set<string>();
    const tempMark = new Set<string>();

    const visit = (nodeId: string) => {
      if (tempMark.has(nodeId)) {
        throw new Error(`Cycle detected involving node ${nodeId}`);
      }
      if (visited.has(nodeId)) {
        return;
      }

      tempMark.add(nodeId);
      const node = graph.getNode(nodeId);
      if (node) {
        // Visit all upstream nodes first
        for (const source of orderedNeighbours(graph, node, 'upstream')) visit(source.id);
        // A loop box's contents sort inside it, after what the box waits for.
        for (const member of loopMembers(node)) if (loopAbove(member) === node) visit(member.id);
      }

      tempMark.delete(nodeId);
      visited.add(nodeId);
      sorted.push(nodeId);
    };

    // Visit all nodes (filter elements by type)
    const nodes = graph.nodes;
    for (const node of nodes) {
      const unit = loopOwner(node) ?? node;
      if (!visited.has(unit.id)) {
        visit(unit.id);
      }
    }

    return sorted;
  }

  /**
   * Validate a connection before it's added
   */
  static validateConnection(
    graph: GraphHost<Node>,
    fromNodeId: string,
    toNodeId: string,
    fromPortId: string,
    toPortId: string
  ): ValidationError | null {
    const fromNode = graph.getNode(fromNodeId);
    const toNode = graph.getNode(toNodeId);

    if (!fromNode || !toNode) {
      return {
        type: 'invalid_connection',
        message: `Invalid connection: node not found`,
        nodeIds: [fromNodeId, toNodeId]
      };
    }

    const fromPort = fromNode.outputs.find(p => p.id === fromPortId);
    const toPort = toNode.inputs.find(p => p.id === toPortId);

    if (!fromPort || !toPort) {
      return {
        type: 'invalid_connection',
        message: `Invalid connection: port not found`,
        nodeIds: [fromNodeId, toNodeId]
      };
    }

    // Check port types match
    if (fromPort.portType !== toPort.portType) {
      return {
        type: 'invalid_connection',
        message: `Port type mismatch: cannot connect ${fromPort.portType} to ${toPort.portType}`,
        nodeIds: [fromNodeId, toNodeId]
      };
    }

    // Before the cycle check: a wire to the box itself is both, and this one says what to do.
    const box = forEachLeft<Node>(fromNode, toNode);
    if (box) {
      const output = box.children().find(child => child.type === 'Output');
      return {
        type: 'invalid_connection',
        message: leavesForEach({ node: fromNodeId, port: fromPort.name }, box.id, output?.id),
        nodeIds: [fromNodeId, toNodeId]
      };
    }

    // Check for cycles
    if (this.wouldCreateCycle(graph, fromNodeId, toNodeId, toPortId)) {
      return {
        type: 'cycle',
        message: `Connection would create a cycle: ${fromNodeId} -> ${toNodeId}`,
        nodeIds: [fromNodeId, toNodeId]
      };
    }

    return null;
  }

  /**
   * Validate the entire graph
   */
  static validateGraph(graph: GraphHost<Node>): ValidationResult {
    const errors: ValidationError[] = [];
    const warnings: ValidationError[] = [];

    // Check for cycles
    const cycles = this.detectCycles(graph);
    if (cycles.length > 0) {
      cycles.forEach(cycle => {
        errors.push({
          type: 'cycle',
          message: `Cycle detected: ${cycle.join(' -> ')}`,
          nodeIds: cycle
        });
      });
    }

    // Validate all connections
    for (const conn of graph.connections) {
      const fromNode = graph.getNode(conn.from.nodeId);
      const toNode = graph.getNode(conn.to.nodeId);

      if (!fromNode || !toNode) {
        errors.push({
          type: 'invalid_connection',
          message: `Connection references non-existent node`,
          connectionId: conn.id,
          nodeIds: [conn.from.nodeId, conn.to.nodeId]
        });
        continue;
      }

      const fromPort = fromNode.outputs.find(p => p.id === conn.from.portId);
      const toPort = toNode.inputs.find(p => p.id === conn.to.portId);

      if (!fromPort || !toPort) {
        errors.push({
          type: 'invalid_connection',
          message: `Connection references non-existent port`,
          connectionId: conn.id,
          nodeIds: [conn.from.nodeId, conn.to.nodeId]
        });
        continue;
      }

      // Check port types match
      if (fromPort.portType !== toPort.portType) {
        errors.push({
          type: 'invalid_connection',
          message: `Port type mismatch in connection`,
          connectionId: conn.id,
          nodeIds: [conn.from.nodeId, conn.to.nodeId]
        });
      }
    }

    // Check for orphaned nodes (nodes with no connections)
    // Entry point nodes (nodes with no input connections) are not considered orphaned
    const connectedNodes = new Set<string>();
    for (const conn of graph.connections) {
      connectedNodes.add(conn.from.nodeId);
      connectedNodes.add(conn.to.nodeId);
    }

    const nodes = graph.nodes;
    const orphanedNodes = nodes.filter(n => {
      // A node is orphaned if it has no connections AND is not an entry point
      const hasNoConnections = !connectedNodes.has(n.id);
      const isEntryPoint = n.inputs.every(p => p.connections.length === 0);
      return hasNoConnections && !isEntryPoint;
    });
    
    if (orphanedNodes.length > 0) {
      warnings.push({
        type: 'orphaned_node',
        message: `Found ${orphanedNodes.length} orphaned node(s) with no connections`,
        nodeIds: orphanedNodes.map(n => n.id)
      });
    }

    // Check entry points exist
    const entryPoints = nodes.filter(
      node => node.inputs.every(p => p.connections.length === 0)
    );
    if (entryPoints.length === 0 && nodes.length > 0) {
      warnings.push({
        type: 'invalid_entry_point',
        message: 'No entry points found (all nodes have input connections)'
      });
    }

    return {
      valid: errors.length === 0,
      errors,
      warnings
    };
  }
}

