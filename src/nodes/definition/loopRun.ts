/**
 * Runs a loop from its plan. It knows no Studio node, so the page and a worker
 * run the same code. `loopPlan.ts` makes the plan.
 */
import type { NodeDefinition } from '../../../packages/contracts/src/index.js';
import { createBrowserRuntimeHost } from '../../../packages/runtime/src/browser.js';
import { addNotices, NOTICE_CODE, type NodeNotice, type PieceMemory } from '../../../packages/runtime/src/pieceMemory.js';
import { createRuntime } from '../../../packages/runtime/src/runtime.js';
import type { CascadeDocument, CreateRuntimeOptions, DefinitionNodeRegistration, LoadedCascadeGraph, LoopPass, RuntimeCapabilities } from '../../../packages/runtime/src/types.js';
import type { PlanLoop } from './loopFollow.js';

export type PlanWire = [[string, number, string], [string, number, string]];

export interface PlanNode {
  readonly id: string;
  readonly module: string;
  readonly parent?: string;
  readonly bypass?: boolean;
  readonly inputs?: Readonly<Record<string, unknown>>;
  readonly props?: Readonly<Record<string, { readonly value: unknown; readonly expression?: string }>>;
}

/** A bypassed node's ports. */
export interface PlanBypass {
  readonly module: string;
  readonly inputs: Readonly<Record<string, { readonly type: string; readonly variadic?: boolean }>>;
  readonly outputs: Readonly<Record<string, { readonly type: string }>>;
}

/** One loop and all it needs to run, as plain data. */
export interface LoopPlan {
  readonly boxId: string;
  readonly nodes: readonly PlanNode[];
  readonly wires: readonly PlanWire[];
  readonly seed?: number;
  readonly when: { readonly frame: number; readonly fps?: number };
  /** Values from outside the loop, each under the id and module of the node that stands in for it. */
  readonly outside: readonly { readonly id: string; readonly value: unknown }[];
  readonly bypassed: readonly PlanBypass[];
  /** Each node's data outputs: Studio's name for one, and the runtime's. */
  readonly outputs: readonly { readonly id: string; readonly ports: readonly (readonly [name: string, port: string])[] }[];
  /** The box, and every loop inside it. */
  readonly loops: readonly PlanLoop[];
  /** By loop, the pass a person chose to look at, from 0. */
  readonly chosen: readonly (readonly [id: string, index: number])[];
  /** How long a node may run, in ms, for those with a limit. */
  readonly limits: readonly (readonly [id: string, ms: number])[];
}

/** The loop failed: in the node named, or as a whole. */
export class LoopFault extends Error {
  constructor(message: string, readonly nodeId?: string) {
    super(message);
    this.name = 'LoopFault';
  }
}

export const pastLimit = (nodeId: string, limit: number): LoopFault => new LoopFault(`Node execution timeout after ${limit}ms`, nodeId);

/** A node that only hands over a value from outside the box. */
function standIn(moduleId: string, value: unknown): DefinitionNodeRegistration {
  return {
    kind: 'definition-v1',
    moduleId,
    definition: { apiVersion: 1, runsOn: 'portable', outputs: { value: { kind: 'data', type: 'any' } } } as NodeDefinition,
    loadExecute: async () => ({ outputs }) => {
      if (value !== undefined) (outputs as unknown as { value: { set(next: unknown): void } }).value.set(value);
    },
  };
}

/**
 * A bypassed node as Studio shows it: an output takes the input of its own name
 * and type, or nothing. Textures go by the runtime's own bypass, which only
 * covers nodes that make one. It needs nothing the node needed to cook.
 */
function passThrough({ module, inputs, outputs }: PlanBypass): DefinitionNodeRegistration {
  const passed = Object.keys(outputs).filter(name => inputs[name]?.type === outputs[name].type && !inputs[name].variadic);
  return {
    kind: 'definition-v1',
    moduleId: module,
    definition: { apiVersion: 1, runsOn: 'portable', inputs, outputs } as unknown as NodeDefinition,
    loadExecute: async () => context => {
      const from = context.inputs as Record<string, unknown>;
      const to = context.outputs as unknown as Record<string, { set(value: unknown): void }>;
      for (const name of passed) if (from[name] !== undefined) to[name].set(from[name]);
    },
  };
}

/** The modules a plan brings with it, which no registry has. */
export function planModules(plan: LoopPlan): Map<string, DefinitionNodeRegistration> {
  return new Map([
    ...plan.outside.map(({ id, value }) => [id, standIn(id, value)] as const),
    ...plan.bypassed.map(ports => [ports.module, passThrough(ports)] as const),
  ]);
}

/**
 * Holds each node of a run to its own time limit, as `Node.execute` does
 * outside a box. A run cooks one node at a time, so one timer follows the
 * latest to start. A box only waits for its contents, so it has no limit.
 */
function nodeTimeouts(graph: LoadedCascadeGraph, limits: ReadonlyMap<string, number>, started?: (nodeId: string) => void) {
  let running: { id: string; limit: number; since: number } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let due = Infinity;
  let fail: (error: Error) => void = () => {};
  const check = (): void => {
    clearTimeout(timer);
    due = Infinity;
    if (!running) return;
    const { id, limit, since } = running;
    const left = since + limit - performance.now();
    if (left > 0) {
      due = since + limit;
      timer = setTimeout(check, left);
    } else fail(pastLimit(id, limit));
  };
  const unsubscribe = graph.subscribe(event => {
    if (event.type === 'node:start') {
      started?.(event.nodeId);
      const limit = limits.get(event.nodeId);
      running = limit === undefined ? undefined : { id: event.nodeId, limit, since: performance.now() };
      // Left alone while it is due first: arming one per step would add up.
      if (running && running.since + running.limit < due) check();
    } else if (event.type === 'node:complete') running = undefined;
  });
  return {
    exceeded: new Promise<never>((_, reject) => { fail = reject; }),
    stop: () => { unsubscribe(); clearTimeout(timer); },
  };
}

/** What the thread that runs a plan has. */
export interface LoopHost {
  resolve(moduleId: string): DefinitionNodeRegistration | undefined;
  capabilitiesOf(nodeId: string): RuntimeCapabilities | undefined;
  readonly textures?: CreateRuntimeOptions['textures'];
  /** What earlier runs of this graph's loops left: an unchanged piece is then not run again, unless it is shown. */
  readonly pieces?: PieceMemory;
  /** Told of each node just before it runs. */
  started?(nodeId: string): void;
}

export interface OpenLoop {
  /** What the nodes have said of their results so far. */
  readonly notices: readonly NodeNotice[];
  /** A node's outputs as they are now, by Studio's names. */
  valuesOf(nodeId: string): Record<string, unknown>;
  /** Runs the loop once. A loop that failed or was stopped gives its fault; a node past its limit throws one. */
  run(signal: AbortSignal, onLoopPass: (pass: LoopPass) => void): Promise<LoopFault | undefined>;
  dispose(): void;
}

/** Loads a plan, ready to run. Throws a `LoopFault` for a node that cannot cook here. */
export async function openLoop(plan: LoopPlan, host: LoopHost): Promise<OpenLoop> {
  const runtime = createRuntime({
    ...(host.textures ? { textures: host.textures } : {}),
    ...(host.pieces ? { pieces: host.pieces } : {}),
    host: {
      ...createBrowserRuntimeHost({ modules: { resolve: async id => host.resolve(id) ?? null } }),
      nodeCapabilities: ({ id }) => host.capabilitiesOf(id),
    },
    values: 'trust',
  });
  // Not awaited: a node past its limit may never finish, and this waits for it.
  const dispose = (): void => { void runtime.dispose(); };
  const ids = new Set(plan.outputs.map(({ id }) => id));
  try {
    const loaded = await runtime.load({
      version: '0.2', nodes: plan.nodes, connections: plan.wires, ...(plan.seed === undefined ? {} : { seed: plan.seed }),
    } as unknown as CascadeDocument);
    // Asked before the run, so the node that cannot cook here is the one that says so.
    const blocked = loaded.preflight().find(item => item.code !== 'runtime/unchecked-type');
    if (blocked) throw new LoopFault(blocked.message, memberAt(blocked.path));
    const ports = new Map(plan.outputs.map(node => [node.id, node.ports]));
    const chosen = new Map(plan.chosen);
    const showsPiece = (loopId: string, index: number, count: number): boolean => index === Math.min(chosen.get(loopId) ?? count - 1, count - 1);
    const notices: NodeNotice[] = [];
    loaded.subscribe(event => {
      if (event.type !== 'diagnostic' || event.diagnostic.code !== NOTICE_CODE) return;
      addNotices(notices, [{ node: event.diagnostic.path ?? plan.boxId, message: event.diagnostic.message }]);
    });
    return {
      notices,
      valuesOf(nodeId) {
        const cooked = loaded.getOutputs(nodeId);
        return Object.fromEntries((ports.get(nodeId) ?? []).map(([name, port]) => [name, cooked.get(port)]));
      },
      async run(signal, onLoopPass) {
        const timeouts = nodeTimeouts(loaded, new Map(plan.limits), host.started);
        const result = await Promise.race([loaded.run({ ...plan.when, signal, onLoopPass, ...(host.pieces ? { showsPiece } : {}) }), timeouts.exceeded]).finally(timeouts.stop);
        if (result.status === 'completed') return undefined;
        const failure = result.diagnostics[result.diagnostics.length - 1];
        const message = failure?.message ?? `The loop ${result.status}`;
        const member = memberAt(failure?.path);
        // Whoever shows the fault names the node itself.
        return new LoopFault(member && message.startsWith(`${member} `) ? message.slice(member.length + 1) : message, member);
      },
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }

  /** The node a diagnostic is about, unless it is the box itself or none of ours. */
  function memberAt(path: string | undefined): string | undefined {
    return path !== undefined && path !== plan.boxId && ids.has(path) ? path : undefined;
  }
}
