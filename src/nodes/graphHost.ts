/**
 * The graph as the code beneath it sees it: a leaf of types only, so Node,
 * CookScheduler, the annotations, the definition adapter, the validator and
 * the expression binding can name the graph without importing Graph.ts,
 * which imports all of them. Graph implements `GraphHost<Node>`; the node
 * type is a parameter so this file never imports Node either.
 */
import type { AssetManager } from '../engine/AssetManager.js';
import type { PackageManager } from '../engine/PackageManager.js';
import type { Connection } from '../types/node.types.js';
import type { GraphTextures } from './definition/graphTextures.js';

/** Finding nodes by id: all the expression binding and the validator need. */
export interface NodeLookup<N> {
  readonly nodes: N[];
  connections: Connection[];
  getNode(nodeId: string): N | null;
}

/** The part of CookScheduler a node drives. */
export interface NodeCookScheduler<N> {
  notifyNodeStateChange(): void;
  markStale(node: N, origin?: 'self' | 'upstream'): void;
  markDownstreamStale(node: N): void;
  flush(entryNode?: N): Promise<void>;
  subscribe?(listener: (status: { readonly phase: string }) => void): () => void;
}

/** What a node, the scheduler and node classes call on their graph. */
export interface GraphHost<N> extends NodeLookup<N> {
  packageManager: PackageManager;
  assetManager: AssetManager;
  seed?: number;
  cookingNodes: Set<N>;
  readonly scheduler: NodeCookScheduler<N>;
  /** The textures on this graph's wires, made by the first cook that needs them. Null once the graph closed. */
  textures?: GraphTextures | null;
  generateUniqueNodeId(baseId: string, excludeElementId?: string): string;
  nodeByPath(path: string): N | null;
  renameElement(oldId: string, newId: string): boolean;
  disconnect(connectionId: string): unknown;
  getTopologicalOrder(): string[];
  isDownstreamOfCooking(node: N): boolean;
  pendingConnectionTargets(): ReadonlySet<string>;
}
