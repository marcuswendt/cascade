/**
 * Describes a loop box, or a block by its Loop End, as a small document: the
 * box, its contents, and a stand-in for every outside output they read.
 */
import type { NodeDefinition } from '../../../packages/contracts/src/index.js';
import { builtinNodeRegistration } from '../../../packages/runtime/src/builtins/index.js';
import { bundleFieldReferences } from '../../../packages/runtime/src/expressions/bundlePaths.js';
import { LOOP_END_MODULE, LOOP_PIECE_MODULE, LOOP_START_MODULE } from '../../../packages/runtime/src/loopLayout.js';
import type { DefinitionNodeRegistration, RuntimeCapabilities } from '../../../packages/runtime/src/types.js';
import { cookedProps } from '../cookOverrides.js';
import type { GraphHost } from '../graphHost.js';
import { LoopMemberError, isLoop, loopAbove, loopMembers } from '../loopBoxes.js';
import { loopChoices } from '../loopShown.js';
import type { Node } from '../Node.js';
import type { PlanLoop } from './loopFollow.js';
import type { LoopPlan, PlanBypass, PlanNode, PlanWire } from './loopRun.js';

/** What Studio attached to a node: see `attachDefinition`. */
export interface AttachedDefinition {
  readonly registration: DefinitionNodeRegistration;
  readonly capabilities: RuntimeCapabilities;
}

export interface PreparedLoop {
  readonly plan: LoopPlan;
  /** The nodes inside that cook. */
  readonly members: readonly Node[];
  /** The box and its members, by id. */
  readonly inside: ReadonlyMap<string, Node>;
  /** By module id, as each node declares it. What the plan brings itself is not here. */
  readonly registrations: ReadonlyMap<string, DefinitionNodeRegistration>;
}

/** The runtime pairs a block by these, so they keep their ids when bypassed. Only the Loop End has a bypass there. */
const BLOCK_MODULES = [LOOP_START_MODULE, LOOP_PIECE_MODULE, LOOP_END_MODULE];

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

/** A bypassed node's data ports: all that is left of it. */
function bypassOf(node: Node, { registration }: AttachedDefinition): PlanBypass {
  const dataPorts = (ports: NodeDefinition['inputs'] | NodeDefinition['outputs']) =>
    Object.fromEntries(Object.entries(ports ?? {}).filter(([, port]) => port.kind === 'data'));
  return {
    module: `bypassed:${node.id}`,
    inputs: dataPorts(registration.definition.inputs) as unknown as PlanBypass['inputs'],
    outputs: dataPorts(registration.definition.outputs) as unknown as PlanBypass['outputs'],
  };
}

/** Whether a bypassed box between `node` and `box` keeps it from cooking. A bypassed Loop End still takes its value from its Loop. */
function isShutOff(node: Node, box: Node, attached: AttachedDefinition | undefined): boolean {
  let above = loopAbove<Node>(node);
  if (above && above !== box && attached?.registration.moduleId === LOOP_START_MODULE) above = loopAbove<Node>(above);
  for (; above && above !== box; above = loopAbove<Node>(above)) if (above.bypass) return true;
  return false;
}

/** The loops of a cook: which nodes and which loops each holds directly. */
function loopsOf(box: Node, members: readonly Node[]): PlanLoop[] {
  const under = (loop: Node) => members.filter(member => loopAbove<Node>(member) === loop);
  return [box, ...members.filter(member => isLoop<Node>(member))].map(loop => ({
    id: loop.id,
    ...(loop === box ? {} : { above: loopAbove<Node>(loop)!.id }),
    nodes: under(loop).map(({ id }) => id),
    inner: under(loop).filter(member => isLoop<Node>(member)).map(({ id }) => id),
  }));
}

export async function prepareLoop(
  box: Node,
  graph: GraphHost<Node>,
  attachedTo: (node: Node) => AttachedDefinition | undefined,
  signal: AbortSignal | null,
): Promise<PreparedLoop> {
  const members = loopMembers<Node>(box).filter(member => !isShutOff(member, box, attachedTo(member)));
  await Promise.all(members.map(member => member.moduleLoading));
  signal?.throwIfAborted();

  const inside = new Map([box, ...members].map(node => [node.id, node]));
  const registrations = new Map<string, DefinitionNodeRegistration>();
  const outside = new Map<string, unknown>();
  const bypassed: PlanBypass[] = [];
  const nodes: PlanNode[] = [];
  const wires: PlanWire[] = [];

  for (const node of inside.values()) {
    const attached = attachedTo(node);
    const ofBlock = attached && BLOCK_MODULES.includes(attached.registration.moduleId);
    const off = node.bypass && attached && !ofBlock ? bypassOf(node, attached) : undefined;
    const passes = node.bypass && attached?.registration.moduleId === LOOP_END_MODULE;
    const moduleId = off?.module ?? moduleIdOf(node, attached);
    const registration = attached?.registration ?? builtinNodeRegistration(moduleId);
    if (!registration) throw new LoopMemberError(node, new Error(`${moduleId} cannot run inside a loop: it did not load, or is not a definition-v1 node`));
    if (off) bypassed.push(off);
    else registrations.set(moduleId, registration);

    const declared = off ? {} : registration.definition.props ?? {};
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
        if (!outside.has(id)) {
          outside.set(id, source.outputs[at].value);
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

  const fps = (graph as { timeline?: { fps?: number } | null }).timeline?.fps;
  const seed = box.documentSeed;
  const plan: LoopPlan = {
    boxId: box.id,
    nodes,
    wires,
    ...(seed === undefined ? {} : { seed }),
    when: { frame: box.currentFrame(), ...(fps ? { fps } : {}) },
    outside: [...outside].map(([id, value]) => ({ id, value })),
    bypassed,
    outputs: [...inside.values()].map(node => ({
      id: node.id,
      ports: node.outputs.flatMap((port, index) => port.portType === 'trigger' ? [] : [[port.name, portName(node, 'output', index)] as const]),
    })),
    loops: loopsOf(box, members),
    chosen: [box, ...members].flatMap(node => loopChoices.has(node) ? [[node.id, loopChoices.get(node)!] as const] : []),
    limits: [...inside.values()].filter(node => Number.isFinite(node.executionTimeout)).map(node => [node.id, node.executionTimeout] as const),
  };
  return { plan, members, inside, registrations };
}
