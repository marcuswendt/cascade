/**
 * Expression Engine for Cascade — Studio binding
 *
 * The engine itself now lives in the neutral runtime
 * (`@cascade/runtime/expressions`), so a headless cook can evaluate a
 * parameter expression with the same code Studio uses. What remains here is the
 * binding to Studio's compatibility `Graph`/`Node`: path resolution, input
 * lookup, and graph-wide path validation.
 *
 * Expressions have access to:
 * - Channel functions: ch(), chs(), chv()
 * - Time variables: $F / $FF / $T / $FPS, with time, frame, fframe, fps as aliases
 * - Math utilities: fit(), clamp(), lerp(), noise(), etc.
 * - Node queries: opexist(), opinput()
 */

import { ExpressionEvaluator } from '@cascade/runtime/expressions';
import type {
  CompiledExpression as RuntimeCompiledExpression,
  ExpressionContext as RuntimeExpressionContext,
  ExpressionScope,
  PathWarning
} from '@cascade/runtime/expressions';
import { parseBundleFieldPath } from '../../../packages/runtime/src/expressions/bundlePaths.js';
import type { InputPort, Prop } from '../../types/node.types.js';
import type { NodeLookup } from '../../nodes/graphHost.js';

/**
 * The part of a Studio `Node` an expression reads. Structural, so this file
 * does not import Node.ts, which imports the engine singleton below.
 */
export interface ExpressionNode {
  id: string;
  props: Record<string, Prop>;
  inputs: InputPort[];
  path(): string;
  node(relativePath: string): ExpressionNode | null;
}

/** Expression context passed to evaluated expressions */
export type ExpressionContext = RuntimeExpressionContext<ExpressionNode>;

/** Compiled expression ready for evaluation */
export type CompiledExpression = RuntimeCompiledExpression<ExpressionNode>;

export type { PathWarning };

/**
 * Expression Engine - compiles and evaluates expressions against a Studio graph
 */
export class ExpressionEngine extends ExpressionEvaluator<ExpressionNode> {
  private graph: NodeLookup<ExpressionNode> | null = null;

  constructor() {
    super();
    const scope: ExpressionScope<ExpressionNode> = {
      resolveParam: (from, path) => this.resolveNodePath(from, path),
      nodeExists: (from, path) => from.node(path) !== null,
      inputNode: (from, index) => this.resolveInput(from, index)
    };
    this.setScope(scope);
  }

  /**
   * Set the graph reference for node lookups
   */
  setGraph(graph: NodeLookup<ExpressionNode>): void {
    this.graph = graph;
  }

  /**
   * Resolve a path to get the parameter value
   */
  private resolveNodePath(fromNode: ExpressionNode, path: string): { value: unknown } | null {
    // Parse path: could be node path or node/param path
    const lastSlash = path.lastIndexOf('/');

    if (lastSlash === -1 || path.startsWith('./')) {
      // Relative to current node - it's a param name
      const paramName = path.replace('./', '');
      const prop = fromNode.props[paramName];
      if (prop) return { value: prop.value };
      return this.resolveBundleField(fromNode, paramName);
    }

    // Try to resolve as node/param
    const nodePath = path.substring(0, lastSlash) || '.';
    const paramName = path.substring(lastSlash + 1);

    const targetNode = fromNode.node(nodePath);
    if (!targetNode) return null;

    const prop = targetNode.props[paramName];
    return prop ? { value: prop.value } : null;
  }

  /**
   * `format.dpi`: field `dpi` of the bundle wired into this node's `format`
   * input. Read off the input port, so it is whatever the producer committed
   * on its last cook, which the wire guarantees came first.
   */
  private resolveBundleField(node: ExpressionNode, name: string): { value: unknown } | null {
    const reference = parseBundleFieldPath(name);
    if (!reference) return null;
    const port = node.inputs.find(input => input.name === reference.port);
    if (!port || port.dataType !== 'bundle') return null;
    const bundle = port.value;
    if (bundle === null || typeof bundle !== 'object') return null;
    if (!Object.prototype.hasOwnProperty.call(bundle, reference.field)) return null;
    return { value: (bundle as Record<string, unknown>)[reference.field] };
  }

  /**
   * Get input node by index
   */
  private resolveInput(node: ExpressionNode, index: number): ExpressionNode | null {
    if (!this.graph) return null;

    const inputPort = node.inputs[index];
    if (!inputPort || inputPort.connections.length === 0) return null;

    const conn = inputPort.connections[0];
    return this.graph.getNode(conn.from.nodeId);
  }

  /**
   * Validate all expression paths in the graph
   * Returns list of broken paths with their locations
   */
  validateAllPaths(): PathWarning[] {
    if (!this.graph) return [];

    const warnings: PathWarning[] = [];

    for (const node of this.graph.nodes) {
      for (const [propKey, prop] of Object.entries(node.props)) {
        if (!prop.expression) continue;

        // Extract paths from expression
        const paths = this.extractDependencies(prop.expression);

        for (const path of paths) {
          if (!this.validatePath(node, path)) {
            warnings.push({
              nodeId: node.id,
              nodePath: node.path(),
              propName: propKey,
              expression: prop.expression,
              brokenPath: path
            });
          }
        }
      }
    }

    return warnings;
  }
}

// Global singleton instance
export const expressionEngine = new ExpressionEngine();
