/**
 * Cooks a loop box in Studio by handing it to the runtime.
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
import type { CascadeDocument, DefinitionNodeRegistration, RuntimeCapabilities } from '../../../packages/runtime/src/types.js';
import { cookedProps } from '../cookOverrides.js';
import type { GraphHost } from '../graphHost.js';
import { LoopCook, LoopMemberError, loopMembers } from '../loopBoxes.js';
import type { Node } from '../Node.js';

/** What Studio attached to a node: see `attachDefinition`. */
export interface AttachedDefinition {
  readonly registration: DefinitionNodeRegistration;
  readonly capabilities: RuntimeCapabilities;
}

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

export async function cookLoopBox(
  box: Node,
  graph: GraphHost<Node>,
  attachedTo: (node: Node) => AttachedDefinition | undefined,
): Promise<LoopCook<Node>> {
  const signal = box.cookSignal;
  const members = loopMembers<Node>(box);
  await Promise.all(members.map(member => member.moduleLoading));
  signal?.throwIfAborted();

  const inside = new Map([box, ...members].map(node => [node.id, node]));
  const registrations = new Map<string, DefinitionNodeRegistration>();
  const nodes: unknown[] = [];
  const wires: Wire[] = [];

  for (const node of inside.values()) {
    const attached = attachedTo(node);
    const moduleId = moduleIdOf(node, attached);
    const registration = attached?.registration ?? builtinNodeRegistration(moduleId);
    if (!registration) throw new LoopMemberError(node, new Error(`${moduleId} cannot run inside a loop: it is not a definition-v1 node`));
    registrations.set(moduleId, registration);

    const declared = registration.definition.props ?? {};
    const values = { ...Object.fromEntries(Object.entries(node.props).map(([name, prop]) => [name, prop.value])), ...cookedProps(node) };
    const props = Object.fromEntries(Object.entries(values)
      .filter(([name, value]) => name in declared && value !== undefined)
      .map(([name, value]) => [name, { value }]));
    const inputs: Record<string, unknown> = {};
    node.inputs.forEach((port, index) => {
      const name = portName(node, 'input', index);
      if (!port.connections.length && port.value !== undefined && port.value !== null) inputs[name] = port.value;
      for (const { from } of port.connections) {
        const source = graph.getNode(from.nodeId);
        const at = source?.outputs.findIndex(output => output.id === from.portId) ?? -1;
        if (!source || at < 0) continue;
        if (inside.has(source.id)) {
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
      ...(node !== box && node.parent ? { parent: node.parent.id } : {}),
      ...(node.bypass ? { bypass: true } : {}),
      inputs,
      props,
    });
  }

  const host = createBrowserRuntimeHost({ modules: { resolve: async id => registrations.get(id) ?? null } });
  const runtime = createRuntime({
    host: {
      ...host,
      nodeCapabilities: ({ id }) => {
        const node = inside.get(id);
        return node && attachedTo(node)?.capabilities;
      },
    },
    values: 'trust',
  });
  try {
    const seed = box.documentSeed;
    const loaded = await runtime.load({
      version: '0.2', nodes, connections: wires, ...(seed === undefined ? {} : { seed }),
    } as unknown as CascadeDocument);
    const result = await loaded.run(signal ? { signal } : {});
    signal?.throwIfAborted();
    if (result.status !== 'completed') {
      const failure = result.diagnostics[result.diagnostics.length - 1];
      const member = failure?.path === undefined ? undefined : inside.get(failure.path);
      const message = failure?.message ?? `The loop ${result.status}`;
      if (!member || member === box) throw new Error(message);
      // LoopMemberError names the node itself.
      const named = `${member.id} `;
      throw new LoopMemberError(member, new Error(message.startsWith(named) ? message.slice(named.length) : message));
    }

    const valuesOf = (node: Node): Record<string, unknown> => {
      const cooked = loaded.getOutputs(node.id);
      return Object.fromEntries(node.outputs
        .map((port, index) => [port, cooked.get(portName(node, 'output', index))] as const)
        .filter(([port]) => port.portType !== 'trigger')
        .map(([port, value]) => [port.name, value]));
    };
    const cooked = new Map(members.map(member => [member, valuesOf(member)]));
    for (const [name, value] of Object.entries(valuesOf(box))) {
      box.outputs.find(port => port.name === name)?.setValue(value);
    }
    return new LoopCook(cooked, () => { void runtime.dispose(); });
  } catch (error) {
    await runtime.dispose();
    throw error;
  }
}
