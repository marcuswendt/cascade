import type {
  NodeDefinition,
  NodeExecutionContext,
  ProgressReporter,
} from '../../../packages/contracts/src/index.js';
import type {
  DefinitionNodeRegistration,
  RuntimeCapabilities,
} from '../../../packages/runtime/src/types.js';
import type { DataType, ParamOptions } from '../../types/node.types.js';
import { packagePathToType, registerNodeClasses, registerNodeMetadata, type NodeClass, type NodeFunction } from '../../utils/nodeTypeUtils.js';
import { LOOP_END_MODULE } from '../../../packages/runtime/src/loopLayout.js';
import type { GraphHost } from '../graphHost.js';
import type { AttachedDefinition } from './loopRunner.js';
import { Node } from '../Node.js';
import { cookedProps } from '../cookOverrides.js';
import { CookNotices } from '../nodeNotices.js';
import { gpuLimitShortfall, isGpuHost, optionalGpu } from '../../../packages/runtime/src/gpu.js';
import { graphSeed, nodeSeed, seededRandom } from '../../../packages/runtime/src/seed.js';
import { bundleValueProblem, selectBundleFields, type BundleFieldDefinitions } from '../../../packages/contracts/src/bundle.js';

const silentProgress: ProgressReporter = { report: () => {} };

function parameterOptions(definition: {
  readonly label?: string;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly options?: readonly unknown[];
  readonly expression?: string;
  readonly action?: string;
}): ParamOptions {
  return {
    ...(definition.label ? { label: definition.label } : {}),
    ...(definition.expression ? { defaultExpression: definition.expression } : {}),
    ...(definition.action ? { action: definition.action } : {}),
    ...(definition.min === undefined ? {} : { min: definition.min }),
    ...(definition.max === undefined ? {} : { max: definition.max }),
    ...(definition.step === undefined ? {} : { step: definition.step }),
    ...(definition.options ? {
      // A declared label wins; a bare value is its own label, which is what
      // every definition written before the labelled form meant. Stringifying
      // unconditionally is what turned "Magnific — costs money" into
      // "magnific" and threw away the only notice that it bills per call.
      choices: definition.options.map(option => (
        option !== null && typeof option === 'object' && 'value' in option
          ? {
            value: (option as { value: unknown }).value,
            label: String((option as { label?: unknown }).label ?? (option as { value: unknown }).value),
            ...((option as { disabled?: unknown }).disabled ? { disabled: true } : {}),
          }
          : { value: option, label: String(option) }
      )),
    } : {}),
    promotable: false,
  };
}

/** A bundle port's schema and fields, in the shape Studio's ports carry. */
function bundlePortOptions(port: { readonly type?: string; readonly schema?: string; readonly fields?: unknown }) {
  if (port.type !== 'bundle') return {};
  return {
    ...(port.schema ? { schema: port.schema } : {}),
    ...(Array.isArray(port.fields)
      ? { fieldSelection: port.fields as readonly string[] }
      : port.fields ? { bundleFields: port.fields as BundleFieldDefinitions } : {}),
  };
}

/** What each node was built from, for the loop box that cooks it. */
const attached = new WeakMap<Node, AttachedDefinition>();

export const attachedTo = (node: Node): AttachedDefinition | undefined => attached.get(node);

/** Nodes that take a picture from the page's own store, so it needs no file behind it. */
const pageReaders = new WeakSet<object>();

/** Whether every node wired to this one's outputs reads its picture in the page. */
function readInPage(node: Node, graph: GraphHost<Node> | undefined): boolean {
  return node.outputs.every(port => port.connections.every(({ to }) => {
    const reader = graph?.getNode(to.nodeId);
    return !!reader && pageReaders.has(reader);
  }));
}

const isTexture = (port: { readonly kind?: string; readonly type?: string }): boolean =>
  port.kind === 'data' && port.type === 'texture';

/** The graph's texture wires, loaded by the first node that has some. Null once the graph closed. */
export async function texturesOf(graph: GraphHost<Node> | undefined): Promise<GraphHost<Node>['textures']> {
  if (!graph || graph.textures !== undefined) return graph?.textures;
  const { GraphTextures } = await import('./graphTextures.js');
  // Another node may have made it during the import, or the graph closed.
  return graph.textures === undefined ? (graph.textures = new GraphTextures(graph)) : graph.textures;
}

/** A bypassed node: textures by the graph's rule, any other output takes the input of the same name and type. */
function passThrough(node: Node, definition: NodeDefinition, textures?: ReadonlyMap<string, unknown>): void {
  for (const [name, output] of Object.entries(definition.outputs ?? {})) {
    if (output.kind !== 'data') continue;
    const input = definition.inputs?.[name];
    const same = input?.kind === 'data' && !input.variadic && input.type === output.type;
    const from = same ? node.inputs.find(port => port.name === name)?.value : undefined;
    node.outputs.find(port => port.name === name)?.setValue(textures?.has(name) ? textures.get(name) : from);
  }
}

/** What a Loop End passes on when bypassed: the geometry its Loop was given. Its body did not run, so the wire from it is old. */
function blockInput(end: Node, graph: GraphHost<Node> | undefined): unknown {
  const port = end.inputs.find(({ name }) => name === 'loop');
  const start = end.loopBlocks?.bodies.has(end) ? graph?.getNode(port?.connections[0]?.from.nodeId ?? '') : null;
  return (start ? start.inputs.find(({ name }) => name === 'geometry') : port)?.value;
}

/**
 * Build a node's ports, parameters and triggers from a definition literal, and
 * return the cook that runs its `execute` with a real NodeExecutionContext.
 *
 * Separated from `configureNode` so a caller that does not own the node's
 * function can still use the whole adapter. A library definition is known
 * synchronously, so `configureNode` sets the function itself; a PROJECT module
 * is compiled on demand and hot-reloaded, so its definition only arrives after
 * a fetch — the node already has a function by then, and that function is the
 * one that awaits this. One adapter, two arrival times.
 */
export function attachDefinition(
  node: Node,
  registration: DefinitionNodeRegistration,
  capabilities: RuntimeCapabilities,
): NodeFunction {
  const definition = registration.definition;
  const pendingTriggers = new Map<string, unknown>();
  if (registration.moduleId.startsWith('cascade.image.')) pageReaders.add(node);
  let watched: unknown;
  let triggerSequence = 0;

  // A declaration that says it contains things has to reach the host, or every
  // caller of `isNetwork()` gets a confident no. See `Node.declaredContainer`.
  const container = (definition as { container?: string }).container;
  if (container === 'subnet' || container === 'feedback' || container === 'foreach' || container === 'array') {
    node.declaredContainer = container;
  }
  attached.set(node, { registration, capabilities });
  const endsBlock = registration.moduleId === LOOP_END_MODULE;
  const loops = container === 'feedback' || container === 'foreach' || endsBlock;
  // Each node inside has its own limit; the box takes as long as they do.
  if (loops) node.executionTimeout = Infinity;

  for (const [name, input] of Object.entries(definition.inputs ?? {})) {
    if (input.kind === 'trigger') {
      const port = node.in(name, undefined, {
        type: 'any',
        ...(input.description ? { description: input.description } : {}),
      });
      port.portType = 'trigger';
      port.onTrigger = async (payload?: unknown) => {
        const sequence = triggerSequence++;
        pendingTriggers.set(name, {
          id: `${node.id}:${sequence}`,
          runId: `studio:${node.id}:${sequence}`,
          sequence,
          ...(payload === undefined ? {} : { payload }),
          source: { kind: 'external' },
        });
        node.markDirty();
        await node.execute();
      };
      continue;
    }
    if (input.variadic) {
      node.variadicName = name;
      node.setVariadic(undefined, { type: input.type as DataType });
      continue;
    }
    node.in(name, input.default, {
      type: input.type as DataType,
      ...(input.alsoAccepts ? { alsoAccepts: input.alsoAccepts } : {}),
      ...(input.min === undefined ? {} : { min: input.min }),
      ...(input.max === undefined ? {} : { max: input.max }),
      ...(input.step === undefined ? {} : { step: input.step }),
      ...(input.options ? {
        choices: input.options.map(value => ({ value, label: String(value) })),
      } : {}),
      ...(input.description ? { description: input.description } : {}),
      ...bundlePortOptions(input),
    });
  }

  for (const [name, output] of Object.entries(definition.outputs ?? {})) {
    node.out(
      name,
      output.kind === 'trigger' ? 'trigger' : 'param',
      output.kind === 'data'
        ? { type: output.type as DataType, description: output.description, ...bundlePortOptions(output) }
        : { description: output.description },
    );
  }

  for (const [name, prop] of Object.entries(definition.props ?? {})) {
    const parameter = node.param(name, prop.default, {
      type: prop.type as DataType,
      ...parameterOptions(prop),
    });
    parameter.documentField = 'props';
  }

  const hasTriggerInputs = Object.values(definition.inputs ?? {})
    .some(input => input.kind === 'trigger');
  let executePromise: ReturnType<DefinitionNodeRegistration['loadExecute']> | undefined;
  const makesTextures = Object.values(definition.outputs ?? {}).some(isTexture);
  const wiresTextures = makesTextures || Object.values(definition.inputs ?? {}).some(isTexture);
  // Its bypass is a cook (below), so a clean node already has the right outputs.
  node.executeBypass = () => {};
  return async (_node?: Node, graph?: GraphHost<Node>) => {
    const textures = wiresTextures ? await texturesOf(graph) : graph?.textures;
    if (wiresTextures && textures === null) return; // a closed graph: nobody reads this cook
    if (node.bypass) {
      pendingTriggers.clear();
      if (endsBlock) node.outputs.find(port => port.name === 'geometry')?.setValue(blockInput(node, graph));
      else passThrough(node, definition, makesTextures ? textures?.bypass(node, definition) : undefined);
      return;
    }
    // Runtime trigger branches are dormant until an event reaches them. Studio
    // must not turn loading or an ordinary cook into an implicit trigger.
    if (hasTriggerInputs && pendingTriggers.size === 0) return new CookNotices<Node>(null);
    if (loops && graph) {
      const signal = node.cookSignal;
      return (await import('./loopRunner.js')).cookLoopBox(node, graph, attachedTo, signal, texturesOf);
    }
    for (const name of definition.capabilities ?? []) {
      if (!capabilities[name]) {
        throw new Error(`${registration.moduleId} requires the Studio ${name} capability`);
      }
    }
    const execute = await (executePromise ??= registration.loadExecute('browser'));
    const inputValues: Record<string, unknown> = {};
    for (const [name, input] of Object.entries(definition.inputs ?? {})) {
      inputValues[name] = input.kind === 'trigger'
        ? pendingTriggers.get(name)
        : input.variadic
          ? node.getVariadicInputs().map(port => port.value ?? undefined)
          : input.type === 'bundle' && input.fields
            // Declared fields are the dependency, so they are all it sees.
            ? selectBundleFields(node.inputs.find(port => port.name === name)?.value, input.fields)
            : node.inputs.find(port => port.name === name)?.value;
    }
    pendingTriggers.clear();

    const outputs = Object.fromEntries(Object.entries(definition.outputs ?? {}).map(([name, output]) => {
      const port = node.outputs.find(candidate => candidate.name === name);
      if (!port) throw new Error(`Missing output ${registration.moduleId}.${name}`);
      return [name, output.kind === 'trigger'
        ? { trigger: (payload?: unknown) => port.trigger(payload) }
        : {
          set: (value: unknown) => {
            if (output.type === 'bundle') {
              const problem = bundleValueProblem(value, output.fields as BundleFieldDefinitions | undefined);
              if (problem) throw new Error(`${node.id}.${name} ${problem}`);
            }
            port.setValue(value);
          },
        }];
    }));

    // A GPU node gets a device that is already up, and its own cache scope.
    // Both halves matter: `requestAdapter` is async while `context.capabilities
    // .gpu.device` is not, and a cache keyed per node is what replaces the
    // module-level Map that gave every node its own device.
    let nodeCapabilities = capabilities;
    const gpuHost = ((definition.capabilities ?? []) as readonly string[]).includes('gpu') && isGpuHost(capabilities.gpu)
      ? capabilities.gpu
      : null;
    let gpu: RuntimeCapabilities['gpu'];
    if (gpuHost) {
      await gpuHost.ensure();
      gpu = gpuHost.forNode(node.id);
      const shortfall = gpuLimitShortfall(node.id, definition.gpuLimits, gpu);
      if (shortfall) throw new Error(shortfall);
    } else if (definition.optionalCapabilities?.includes('gpu')) {
      gpu = await optionalGpu(capabilities.gpu, node.id);
      // Not the host itself: its device would throw when read.
      if (!gpu) nodeCapabilities = { ...capabilities, gpu: undefined };
    }
    if (gpu) {
      nodeCapabilities = { ...capabilities, gpu };
      // A texture is only for the page: a legacy, Python or shell reader gets the file it always got.
      const { keepTexture, ...files } = capabilities.assets ?? {};
      if (keepTexture && !readInPage(node, graph)) nodeCapabilities = { ...nodeCapabilities, assets: files as typeof capabilities.assets };
      else if (keepTexture && watched !== gpu.device) {
        // Its picture went with the device, so it is cooked again on the next one.
        const device = watched = gpu.device;
        void device.lost?.then(() => { if (watched === device) node.markDirty(); });
      }
    }

    const wired = textures?.begin(node, definition, wiresTextures ? nodeCapabilities.gpu : undefined, inputValues, outputs);
    if (wired?.gpu) nodeCapabilities = { ...nodeCapabilities, gpu: wired.gpu };

    const seed = nodeSeed(graphSeed({ seed: node.documentSeed }), node.id);
    const said = new Set<string>();
    const context = {
      nodeId: node.id,
      inputs: inputValues,
      outputs,
      props: cookedProps(node),
      capabilities: nodeCapabilities,
      // The node's own cook signal, not a fresh one that nobody aborts. See
      // `Node.cookSignal` for what that cost.
      signal: node.cookSignal ?? new AbortController().signal,
      progress: silentProgress,
      warn: (message: string) => { said.add(message); },
      // The same derivation as the headless runtime, so a seeded node draws
      // the same thing in both hosts.
      seed,
      random: seededRandom(seed),
    } as unknown as NodeExecutionContext<NodeDefinition>;
    try {
      await execute(context);
      wired?.finish();
    } finally {
      wired?.end();
    }
    return new CookNotices<Node>(new Map([[node, said]]));
  };
}

function configureNode(
  node: Node,
  registration: DefinitionNodeRegistration,
  capabilities: RuntimeCapabilities,
): void {
  node.setFunction(attachDefinition(node, registration, capabilities));
}

/** Register a definition-v1 module with the compatibility graph through one adapter. */
export function registerDefinitionNodes(
  registrations: readonly DefinitionNodeRegistration[],
  capabilities: RuntimeCapabilities = {},
): void {
  const libraries = new Map<string, Record<string, NodeClass>>();
  for (const registration of registrations) {
    const parts = registration.moduleId.split('.');
    if (parts.length !== 3 || parts[0] !== 'cascade') {
      throw new Error(`Studio built-ins require cascade.<library>.<node>: ${registration.moduleId}`);
    }
    const libraryId = parts[1];
    const nodeType = packagePathToType(registration.moduleId);
    const classes = libraries.get(libraryId) ?? {};
    classes[nodeType] = class extends Node {
      constructor(id: string, graph: GraphHost<Node>) {
        super(id, nodeType, graph);
      }

      protected setup(): void {
        configureNode(this, registration, capabilities);
      }
    };
    libraries.set(libraryId, classes);
    registerNodeMetadata({
      type: registration.moduleId,
      name: registration.definition.label ?? nodeType,
      icon: registration.definition.icon,
      shape: registration.definition.shape,
      description: registration.definition.description,
      category: libraryId,
    });
  }
  for (const [libraryId, classes] of libraries) registerNodeClasses(libraryId, classes);
}
