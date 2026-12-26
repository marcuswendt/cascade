/**
 * Cooks a loop box, or a block by its Loop End, in Studio by handing it to the runtime.
 *
 * Each cook makes a small document (the box, its contents, and a stand-in for
 * every outside output they read), runs it and gives the values back for
 * `Node.execute` to publish. The loop itself is the runtime's alone, so both
 * hosts give the same result. Loaded on the first cook of a box.
 */
import type { NodeDefinition } from '../../../packages/contracts/src/index.js';
import { createBrowserRuntimeHost } from '../../../packages/runtime/src/browser.js';
import { builtinNodeRegistration } from '../../../packages/runtime/src/builtins/index.js';
import { createRuntime } from '../../../packages/runtime/src/runtime.js';
import { LOOP_END_MODULE, LOOP_PIECE_MODULE, LOOP_START_MODULE } from '../../../packages/runtime/src/loopLayout.js';
import { bundleFieldReferences } from '../../../packages/runtime/src/expressions/bundlePaths.js';
import { hasTexturePorts } from '../../../packages/runtime/src/textures.js';
import type { CascadeDocument, DefinitionNodeRegistration, LoadedCascadeGraph, RuntimeCapabilities } from '../../../packages/runtime/src/types.js';
import { cookedProps } from '../cookOverrides.js';
import type { GraphHost } from '../graphHost.js';
import { LoopCook, LoopMemberError, loopAbove, loopMembers } from '../loopBoxes.js';
import type { Node } from '../Node.js';
import { watchPasses } from './loopPasses.js';

/** What Studio attached to a node: see `attachDefinition`. */
export interface AttachedDefinition {
  readonly registration: DefinitionNodeRegistration;
  readonly capabilities: RuntimeCapabilities;
}

/** The runtime pairs a block by these, so they keep their ids when bypassed. Only the Loop End has a bypass there. */
const BLOCK_MODULES = [LOOP_START_MODULE, LOOP_PIECE_MODULE, LOOP_END_MODULE];

type Wire = [[string, number, string], [string, number, string]];

/** A Studio class node (Input, Output, Subnet, Switch) has no attached definition; the runtime has its twin. */
function moduleIdOf(node: Node, attached: AttachedDefinition | undefined): string {
  return attached?.registration.moduleId
    ?? (node as { modulePath?: string }).modulePath
    ?? `cascade.core.${node.type}`;
}

/** The runtime's name for a port: a subnet's are numbered, whatever the author called them. */
function portName(node: Node, side: 'input' | 'output', index: number): string {
  if (node.declaredContainer === 'subnet' || node.type === 'Subnet') return `${side}_${index}`;
  return (side === 'input' ? node.inputs : node.outputs)[index].name;
}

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
function bypassed(node: Node, { registration }: AttachedDefinition): DefinitionNodeRegistration {
  const dataPorts = <P extends { readonly kind: string }>(ports: Readonly<Record<string, P>> | undefined) =>
    Object.fromEntries(Object.entries(ports ?? {}).filter(([, port]) => port.kind === 'data'));
  const inputs = dataPorts(registration.definition.inputs) as Record<string, { type: string; variadic?: boolean }>;
  const outputs = dataPorts(registration.definition.outputs) as Record<string, { type: string }>;
  const passed = Object.keys(outputs).filter(name => inputs[name]?.type === outputs[name].type && !inputs[name].variadic);
  return {
    kind: 'definition-v1',
    moduleId: `bypassed:${node.id}`,
    definition: { apiVersion: 1, runsOn: 'portable', inputs, outputs } as unknown as NodeDefinition,
    loadExecute: async () => context => {
      const from = context.inputs as Record<string, unknown>;
      const to = context.outputs as unknown as Record<string, { set(value: unknown): void }>;
      for (const name of passed) if (from[name] !== undefined) to[name].set(from[name]);
    },
  };
}

/** Studio cooks every node it was given, whatever `runsOn` says; a capability it lacks is what stops one. */
function hostedHere(registration: DefinitionNodeRegistration): DefinitionNodeRegistration {
  if (registration.definition.runsOn === 'portable') return registration;
  return { ...registration, definition: { ...registration.definition, runsOn: 'portable' } as NodeDefinition };
}

/** Whether a bypassed box between `node` and `box` keeps it from cooking. A bypassed Loop End still takes its value from its Loop. */
function isShutOff(node: Node, box: Node, attached: AttachedDefinition | undefined): boolean {
  let above = loopAbove<Node>(node);
  if (above && above !== box && attached?.registration.moduleId === LOOP_START_MODULE) above = loopAbove<Node>(above);
  for (; above && above !== box; above = loopAbove<Node>(above)) if (above.bypass) return true;
  return false;
}

/**
 * Holds each node of a run to its own time limit, as `Node.execute` does
 * outside a box. A run cooks one node at a time, so one timer follows the
 * latest to start. A box only waits for its contents, so it has no limit.
 */
function nodeTimeouts(graph: LoadedCascadeGraph, inside: ReadonlyMap<string, Node>) {
  let running: { node: Node; since: number } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let due = Infinity;
  let fail: (error: Error) => void = () => {};
  const check = (): void => {
    clearTimeout(timer);
    due = Infinity;
    if (!running) return;
    const { node, since } = running;
    const left = since + node.executionTimeout - performance.now();
    if (left > 0) {
      due = since + node.executionTimeout;
      timer = setTimeout(check, left);
    } else fail(new LoopMemberError(node, new Error(`Node execution timeout after ${node.executionTimeout}ms`)));
  };
  const unsubscribe = graph.subscribe(event => {
    if (event.type === 'node:start') {
      const node = inside.get(event.nodeId);
      running = node && Number.isFinite(node.executionTimeout) ? { node, since: performance.now() } : undefined;
      // Left alone while it is due first: arming one per step would add up.
      if (running && running.since + running.node.executionTimeout < due) check();
    } else if (event.type === 'node:complete') running = undefined;
  });
  return {
    exceeded: new Promise<never>((_, reject) => { fail = reject; }),
    stop: () => { unsubscribe(); clearTimeout(timer); },
  };
}

/** What a run only to look may use: it writes no file, and its pictures do not push out the real ones. */
function lookOnly(capabilities: RuntimeCapabilities | undefined): RuntimeCapabilities | undefined {
  const assets = capabilities?.assets;
  if (!assets) return capabilities;
  const renamed = <V, M extends { suggestedName?: string }, R extends unknown[], T>(keep: ((value: V, metadata: M, ...rest: R) => T) | undefined) =>
    keep && ((value: V, metadata: M, ...rest: R) => keep(value, { ...metadata, suggestedName: `look-${metadata.suggestedName ?? 'image.png'}` }, ...rest));
  return { ...capabilities, assets: {
    ...assets,
    write: () => Promise.reject(new Error('a run only to look writes no file')),
    ...(assets.keepImage ? { keepImage: renamed(assets.keepImage) } : {}),
    ...(assets.keepTexture ? { keepTexture: renamed(assets.keepTexture) } : {}),
  } };
}

export async function cookLoopBox(
  box: Node,
  graph: GraphHost<Node>,
  attachedTo: (node: Node) => AttachedDefinition | undefined,
  /** Taken when the cook began: one superseded since then must not start. */
  signal: AbortSignal | null,
  texturesOf: (graph: GraphHost<Node>) => Promise<GraphHost<Node>['textures']>,
  /** Run only for the pass a person chose: the box's outputs stay, and it stops once it has that pass. */
  look = false,
): Promise<LoopCook<Node>> {
  const members = loopMembers<Node>(box).filter(member => !isShutOff(member, box, attachedTo(member)));
  await Promise.all(members.map(member => member.moduleLoading));
  signal?.throwIfAborted();

  const inside = new Map([box, ...members].map(node => [node.id, node]));
  const registrations = new Map<string, DefinitionNodeRegistration>();
  const nodes: unknown[] = [];
  const wires: Wire[] = [];

  for (const node of inside.values()) {
    const attached = attachedTo(node);
    const ofBlock = attached && BLOCK_MODULES.includes(attached.registration.moduleId);
    const off = node.bypass && attached && !ofBlock ? bypassed(node, attached) : undefined;
    const passes = node.bypass && attached?.registration.moduleId === LOOP_END_MODULE;
    const moduleId = off?.moduleId ?? moduleIdOf(node, attached);
    const registration = off ?? (attached ? hostedHere(attached.registration) : builtinNodeRegistration(moduleId));
    if (!registration) throw new LoopMemberError(node, new Error(`${moduleId} cannot run inside a loop: it did not load, or is not a definition-v1 node`));
    registrations.set(moduleId, registration);

    const declared = registration.definition.props ?? {};
    const values = { ...Object.fromEntries(Object.entries(node.props).map(([name, prop]) => [name, node.evalParm(name) ?? prop.value])), ...cookedProps(node) };
    const props = Object.fromEntries(Object.entries(values)
      .filter(([name, value]) => name in declared && value !== undefined)
      .map(([name, value]) => {
        // One that reads a wired bundle changes with each step, so the runtime works it out.
        const expression = node.props[name]?.expression;
        const perStep = expression && !node.props[name].channel && bundleFieldReferences(expression).length > 0;
        return [name, perStep ? { value: node.props[name].value, expression } : { value }];
      }));
    const inputs: Record<string, unknown> = {};
    node.inputs.forEach((port, index) => {
      if (off && port.portType === 'trigger') return;
      const name = portName(node, 'input', index);
      if (passes && name !== 'loop') return;
      if (!port.connections.length && port.value !== undefined && port.value !== null) inputs[name] = port.value;
      for (const { from } of port.connections) {
        const source = graph.getNode(from.nodeId);
        const at = source?.outputs.findIndex(output => output.id === from.portId) ?? -1;
        if (!source || at < 0) continue;
        if (inside.has(source.id)) {
          if (source.bypass && source.outputs[at].portType === 'trigger') continue;
          wires.push([[source.id, at, portName(source, 'output', at)], [node.id, index, name]]);
          continue;
        }
        // An event from outside does not reach into a cook.
        if (source.outputs[at].portType === 'trigger') continue;
        const id = `outside:${source.id}:${at}`;
        if (!registrations.has(id)) {
          registrations.set(id, standIn(id, source.outputs[at].value));
          nodes.push({ id, module: id });
        }
        wires.push([[id, 0, 'value'], [node.id, index, name]]);
      }
    });
    nodes.push({
      id: node.id,
      module: moduleId,
      ...(node.parent && inside.has(node.parent.id) ? { parent: node.parent.id } : {}),
      ...(off || passes ? { bypass: true } : {}),
      inputs,
      props,
    });
  }

  const host = createBrowserRuntimeHost({ modules: { resolve: async id => registrations.get(id) ?? null } });
  const wiresTextures = [...registrations.values()].some(({ definition }) => hasTexturePorts(definition));
  const textures = wiresTextures ? await texturesOf(graph) : undefined;
  if (textures === null) throw new Error('the graph was closed');
  signal?.throwIfAborted();
  const runtime = createRuntime({
    ...(textures ? { textures: textures.forRun(box, inside) } : {}),
    host: {
      ...host,
      nodeCapabilities: ({ id }) => {
        const node = inside.get(id);
        const capabilities = node && attachedTo(node)?.capabilities;
        return look ? lookOnly(capabilities) : capabilities;
      },
    },
    values: 'trust',
  });
  const stop = new AbortController();
  const abort = (): void => stop.abort(signal?.reason);
  let watch: ReturnType<typeof watchPasses> | undefined;
  let unroot: (() => void) | undefined;
  try {
    const seed = box.documentSeed;
    const loaded = await runtime.load({
      version: '0.2', nodes, connections: wires, ...(seed === undefined ? {} : { seed }),
    } as unknown as CascadeDocument);
    // Asked before the run, so the node that cannot cook here is the one that says so.
    const blocked = loaded.preflight()[0];
    if (blocked) {
      const member = inside.get(blocked.path ?? '');
      throw member && member !== box ? new LoopMemberError(member, new Error(blocked.message)) : new Error(blocked.message);
    }
    const fps = (graph as { timeline?: { fps?: number } | null }).timeline?.fps;
    const when = { frame: box.currentFrame(), ...(fps ? { fps } : {}) };
    const timeouts = nodeTimeouts(loaded, inside);
    const valuesOf = (node: Node): Record<string, unknown> => {
      const cooked = loaded.getOutputs(node.id);
      return Object.fromEntries(node.outputs
        .map((port, index) => [port, cooked.get(portName(node, 'output', index))] as const)
        .filter(([port]) => port.portType !== 'trigger')
        .map(([port, value]) => [port.name, value]));
    };
    const passes = watch = watchPasses(box, members, valuesOf);
    // Set only when the values were put on the nodes. A cook superseded after its run ends never gets there.
    let published = false;
    const publish = (counts?: Parameters<typeof passes.publish>[0]): void => { published = true; passes.publish(counts); };
    unroot = textures?.forRun(box, inside).addRoots(() => passes.held());
    signal?.addEventListener('abort', abort);
    const result = await Promise.race([loaded.run({
      ...when,
      signal: stop.signal,
      onLoopPass: pass => {
        passes.pass(pass);
        if (look && passes.found) stop.abort();
      },
    }), timeouts.exceeded]).finally(timeouts.stop);
    signal?.throwIfAborted();
    // Values nobody published must not keep their pictures pinned.
    const dispose = (): void => { if (!published) passes.drop(); unroot?.(); void runtime.dispose(); };
    if (look && passes.found) return new LoopCook(new Map(), dispose, publish);
    if (result.status !== 'completed') {
      const failure = result.diagnostics[result.diagnostics.length - 1];
      const member = failure?.path === undefined ? undefined : inside.get(failure.path);
      const message = failure?.message ?? `The loop ${result.status}`;
      if (!member || member === box) throw new Error(message);
      // LoopMemberError names the node itself.
      const named = `${member.id} `;
      throw new LoopMemberError(member, new Error(message.startsWith(named) ? message.slice(named.length) : message));
    }

    if (look) return new LoopCook(new Map(), dispose, publish);
    const cooked = new Map(members.map(member => [member, valuesOf(member)]));
    for (const [name, value] of Object.entries(valuesOf(box))) {
      box.outputs.find(port => port.name === name)?.setValue(value);
    }
    return new LoopCook(cooked, dispose, publish);
  } catch (error) {
    watch?.drop();
    unroot?.();
    // Not awaited: a node past its limit may never finish, and this waits for it.
    void runtime.dispose();
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}
