/**
 * GPU run fusion, the runtime's half: which consecutive nodes cook as one run.
 *
 * A host that can cook a chain of image nodes on the GPU (one upload, ping-pong
 * textures, one readback) hands the runtime a `GpuRuns`. The runtime plans the
 * chains here, skips the absorbed nodes and has the tail cook the whole run.
 * Opt-in and never the default: libvips stays the reference.
 */

/** The wiring this planner reads; `RuntimeConnection` satisfies it. */
export interface GpuRunConnection {
  readonly kind: string;
  readonly source: { readonly nodeId: string; readonly outputName: string };
  readonly target: { readonly nodeId: string; readonly inputName: string };
}

/** The node facts this planner reads; `RuntimeNode` satisfies it. */
export interface GpuRunNode {
  readonly id: string;
  readonly moduleId: string;
  readonly props: Readonly<Record<string, unknown>>;
  readonly parent?: string | undefined;
}

/** A node of a fused run, head first. */
export interface GpuRunMember {
  readonly nodeId: string;
  readonly moduleId: string;
  readonly props: Readonly<Record<string, unknown>>;
  /** The input this member reads the previous member (or, for the head, its source) through. */
  readonly chainInput: string;
}

export interface GpuRunRequest {
  readonly members: readonly GpuRunMember[];
  /** What the unfused cook of `nodeId` would see on `name`: the wired source's output, else the node's own input. */
  readonly input: (nodeId: string, name: string) => unknown;
  /** The tail's own context: its id, capabilities and abort signal. */
  readonly context: {
    readonly nodeId: string;
    readonly capabilities: { readonly assets?: unknown };
    readonly signal: unknown;
  };
  /** Sets the tail's `image` output. Not called when an input is missing, as an unfused cook leaves it unset. */
  readonly set: (value: unknown) => void;
}

export interface GpuRuns {
  /** Node ids that must exist as outputs (`--node`, `--out-node`): never absorbed, never the middle of a run. */
  readonly keep: ReadonlySet<string>;
  /** The chain input a node with these props and these wired inputs can join a run through, or undefined. */
  join(moduleId: string, props: Readonly<Record<string, unknown>>, wired: ReadonlySet<string>): string | undefined;
  /** Cook the run, falling back step by step to the host's own kernels; sets the tail's output. */
  cook(request: GpuRunRequest): Promise<void>;
}

export interface GpuRunPlan {
  /** Tail node id to its run. */
  readonly tails: ReadonlyMap<string, readonly GpuRunMember[]>;
  /** Every non-tail member, skipped by the run loop. */
  readonly absorbed: ReadonlySet<string>;
}

export const NO_GPU_RUNS: GpuRunPlan = { tails: new Map(), absorbed: new Set() };

export interface GpuRunPlanInput {
  /** The run's nodes in topological order. */
  readonly ordered: readonly GpuRunNode[];
  readonly connections: readonly GpuRunConnection[];
  readonly gpuRuns: GpuRuns;
  /** Nodes the cache plan cuts, hits or restores: they never fuse. */
  readonly blocked: ReadonlySet<string>;
  /** Nodes whose props read a bundle field, resolved at cook time: they never fuse. */
  readonly readsBundle: (node: GpuRunNode) => boolean;
}

/**
 * Chains: node a feeds node b through b's chain input, a's whole output has
 * that one connection, neither is kept, parented, blocked by the cache plan or
 * reading a bundle field. Runs of two or more.
 */
export function planGpuRuns(input: GpuRunPlanInput): GpuRunPlan {
  const { ordered, connections, gpuRuns, blocked } = input;
  const wired = new Map<string, Set<string>>();
  const outgoing = new Map<string, GpuRunConnection[]>();
  const incoming = new Map<string, GpuRunConnection[]>();
  for (const connection of connections) {
    const into = wired.get(connection.target.nodeId) ?? new Set<string>();
    into.add(connection.target.inputName);
    wired.set(connection.target.nodeId, into);
    const out = outgoing.get(connection.source.nodeId) ?? [];
    out.push(connection);
    outgoing.set(connection.source.nodeId, out);
    const inn = incoming.get(connection.target.nodeId) ?? [];
    inn.push(connection);
    incoming.set(connection.target.nodeId, inn);
  }
  const member = new Map<string, GpuRunMember>();
  for (const node of ordered) {
    if (node.parent || gpuRuns.keep.has(node.id) || blocked.has(node.id) || input.readsBundle(node)) continue;
    const chainInput = gpuRuns.join(node.moduleId, node.props, wired.get(node.id) ?? new Set());
    if (chainInput) member.set(node.id, { nodeId: node.id, moduleId: node.moduleId, props: node.props, chainInput });
  }
  /** b's predecessor in a run: the single connection out of a, landing on b's chain input. */
  const next = new Map<string, string>();
  const previous = new Map<string, string>();
  for (const node of ordered) {
    const b = member.get(node.id);
    if (!b) continue;
    const feeds = (incoming.get(node.id) ?? []).filter((c) => c.target.inputName === b.chainInput);
    if (feeds.length !== 1) continue;
    const connection = feeds[0]!;
    const a = connection.source.nodeId;
    if (!member.has(a) || connection.kind !== "data" || connection.source.outputName !== "image") continue;
    if ((outgoing.get(a) ?? []).length !== 1) continue;
    next.set(a, node.id);
    previous.set(node.id, a);
  }
  const tails = new Map<string, readonly GpuRunMember[]>();
  const absorbed = new Set<string>();
  for (const node of ordered) {
    if (previous.has(node.id) || !next.has(node.id)) continue;
    const run: GpuRunMember[] = [];
    for (let id: string | undefined = node.id; id; id = next.get(id)) run.push(member.get(id)!);
    const tail = run[run.length - 1]!;
    tails.set(tail.nodeId, run);
    for (const part of run) if (part !== tail) absorbed.add(part.nodeId);
  }
  return { tails, absorbed };
}
