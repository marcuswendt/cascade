/**
 * Utilities for handling node type names and package paths
 */

import type { Node } from '@/nodes/Node';
import type { GraphHost } from '@/nodes/graphHost';
import type { CookNotices } from '@/nodes/nodeNotices';
import { getLibraryIdFromType, nodeClassRegistries, packagePathToType } from './nodeTypePaths.js';

export { getLibraryIdFromType, isStandardLibraryNode, packagePathToType, typeToPackagePath } from './nodeTypePaths.js';

// Node function type - receives the node instance and graph
export type NodeFunction = (node: Node, graph: GraphHost<Node>) => void | Promise<void | CookNotices<Node>>;

// Type for class-based node constructors
export type NodeClass = new (id: string, graph: GraphHost<Node>) => Node;

// Source code registry for stdlib nodes (populated by library modules)
const nodeSourceRegistry: Map<string, string> = new Map();

// Node metadata registry (type -> { name, icon, description, etc. })
export interface NodeMetadata {
  type: string;
  name: string;
  icon?: string;
  shape?: string;
  description?: string;
  category?: string;
}
const nodeMetadataRegistry: Map<string, NodeMetadata> = new Map();

/**
 * Register node metadata (display name, icon, etc.)
 * Called by library modules during initialization
 */
export function registerNodeMetadata(metadata: NodeMetadata): void {
  nodeMetadataRegistry.set(metadata.type, metadata);
}

/**
 * Get node metadata for a given type
 * Returns null if no metadata is registered
 */
export function getNodeMetadata(type: string): NodeMetadata | null {
  // Try full type first
  if (nodeMetadataRegistry.has(type)) {
    return nodeMetadataRegistry.get(type) || null;
  }

  // Try short type name
  const shortType = packagePathToType(type);
  if (nodeMetadataRegistry.has(shortType)) {
    return nodeMetadataRegistry.get(shortType) || null;
  }

  return null;
}

/**
 * Get display name for a node type (for generating IDs)
 * Falls back to short type if no metadata exists
 */
export function getNodeDisplayName(type: string): string {
  const metadata = getNodeMetadata(type);
  if (metadata?.name) {
    return metadata.name;
  }
  return packagePathToType(type);
}

/**
 * Register source code for a node type
 * Called by library modules during initialization
 */
export function registerNodeSource(type: string, source: string): void {
  nodeSourceRegistry.set(type, source);
}

/**
 * Get source code for a node type
 * Returns null if no source is registered (custom nodes)
 */
export function getNodeSource(type: string): string | null {
  // Try full package path first
  if (nodeSourceRegistry.has(type)) {
    return nodeSourceRegistry.get(type) || null;
  }

  // Try short type name
  const shortType = packagePathToType(type);
  if (nodeSourceRegistry.has(shortType)) {
    return nodeSourceRegistry.get(shortType) || null;
  }

  return null;
}

/**
 * Register node classes from a library
 * Called by library modules during initialization
 */
export function registerNodeClasses(libraryId: string, classes: Record<string, NodeClass>): void {
  /**
   * Merged, not replaced — and that used to be a `set`.
   *
   * `cascade.core` is registered from two places: `src/nodes/core/index.ts`
   * ships the hand-written classes, and the definition-v1 adapter ships the
   * ones authored as definitions. Replacing meant whichever ran last erased the
   * other, and the failure was invisible until a graph used one of the losers:
   * Marcus, 2026-09-09, *"Failed to load default graph: Unknown Cascade node
   * type: cascade.core.Time"*.
   *
   * `cascade.core.Camera` had the same fault since the day it was written and
   * nothing noticed, because no saved graph had used it in Studio yet — a node
   * that exists, typechecks, has tests and cannot be loaded.
   */
  const existing = nodeClassRegistries.get(libraryId);
  nodeClassRegistries.set(libraryId, existing ? { ...existing, ...classes } : classes);
}

/**
 * Get node class for a given type (class-based nodes)
 * Returns null if no class is available (custom nodes)
 */
export function getNodeClass(type: string): NodeClass | null {
  const libraryId = getLibraryIdFromType(type);
  const nodeType = packagePathToType(type);

  if (!libraryId) {
    return null;
  }

  const registry = nodeClassRegistries.get(libraryId);
  if (registry && registry[nodeType]) {
    return registry[nodeType] as NodeClass;
  }

  return null;
}

/**
 * Compile a custom node from code string
 * Used for embedded and project nodes that aren't part of stdlib
 *
 * The compiled function receives the Computation instance as `node`
 * and can use all Node methods: in(), out(), defineProp(), etc.
 */
export function compileCustomNode(code: string): NodeFunction {
  const wrappedCode = `return (async function(node, graph) {\n${code}\n})(node, graph);`;
  const fn = new Function('node', 'graph', wrappedCode);
  return fn as NodeFunction;
}
