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
import type { GpuCapability, NodeDefinition } from '@cascade/contracts';
import type { RuntimeTextureStore } from '../../packages/runtime/src/textures.js';

/** What the graph's texture store (definition/graphTextures.ts) gives one cook. */
export interface GraphTextureCook {
  /** The node's GPU capability with `outputTexture`; absent for a node without texture ports. */
  readonly gpu?: GpuCapability;
  /** The execute returned: a texture output it did not set is undefined. */
  finish(): void;
  /** The execute settled, whichever way. Its outputs are not committed yet. */
  end(): void;
}

export interface GraphTextureStore<N> {
  begin(
    node: N,
    definition: NodeDefinition,
    gpu: GpuCapability | undefined,
    inputs: Readonly<Record<string, unknown>>,
    outputs: Record<string, { set?: (value: unknown) => void }>,
  ): GraphTextureCook;
  forRun(box: N, inside: ReadonlyMap<string, N>): RuntimeTextureStore;
  bypass(node: N, definition: NodeDefinition): ReadonlyMap<string, unknown>;
  collect(): void;
  dispose(): void;
}

/** The blocks wired on one graph. By node, not id, so a rename moves nothing. */
export interface LoopBlocks<N> {
  /** The Loop End that directly holds each node. One inside a subnet or box there is found through its parent. */
  readonly end: ReadonlyMap<N, N>;
  /** The same, from each Loop End that can run. */
  readonly bodies: ReadonlyMap<N, readonly N[]>;
  /** Why a block cannot run, on the node to say it. Its nodes belong to whatever is around them. */
  readonly faults: ReadonlyMap<N, string>;
}

/** Finding nodes by id: all the expression binding and the validator need. */
export interface NodeLookup<N> {
  readonly nodes: N[];
  connections: Connection[];
  getNode(nodeId: string): N | null;
  /** The loop blocks its wires make now. */
  readonly loopBlocks?: LoopBlocks<N> | null;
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
  textures?: GraphTextureStore<N> | null;
  /** The worker that cooks this graph's loops: see `loopThread.ts`. Null once the graph closed. */
  loopThread?: { end(): void } | null;
  generateUniqueNodeId(baseId: string, excludeElementId?: string): string;
  nodeByPath(path: string): N | null;
  renameElement(oldId: string, newId: string): boolean;
  disconnect(connectionId: string): unknown;
  /** Forget a loaded file's wires still waiting for this port. */
  dropPendingWires?(nodeId: string, side: 'from' | 'to', name: string | undefined, index: number): void;
  getTopologicalOrder(): string[];
  isDownstreamOfCooking(node: N): boolean;
  pendingConnectionTargets(): ReadonlySet<string>;
}
