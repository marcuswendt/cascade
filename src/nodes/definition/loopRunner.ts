/**
 * Cooks a loop box, or a block by its Loop End, in Studio by handing it to the runtime.
 *
 * Each cook describes the loop as a small document (`loopPlan.ts`), runs it
 * (`loopRun.ts`) and gives the values back for `Node.execute` to publish. The
 * loop itself is the runtime's alone, so both hosts give the same result.
 * Loaded on the first cook of a box.
 */
import type { NodeDefinition } from '../../../packages/contracts/src/index.js';
import { hasTexturePorts } from '../../../packages/runtime/src/textures.js';
import type { NodeNotice } from '../../../packages/runtime/src/pieceMemory.js';
import type { DefinitionNodeRegistration, RuntimeCapabilities } from '../../../packages/runtime/src/types.js';
import { unpackError } from '../../../packages/runtime/src/loopWorker/index.js';
import type { GraphHost } from '../graphHost.js';
import { LoopCook, LoopMemberError } from '../loopBoxes.js';
import { loopPlaces } from '../loopViewStore.js';
import type { Node } from '../Node.js';
import { showPasses, watchPasses } from './loopPasses.js';
import type { Values } from './loopFollow.js';
import { prepareLoop, type AttachedDefinition, type PreparedLoop } from './loopPlan.js';
import { LoopFault, openLoop, planModules, type OpenLoop } from './loopRun.js';
import { loopThreadOf, loopWorkers, mayMove } from './loopThread.js';

export type { AttachedDefinition } from './loopPlan.js';

/** Studio cooks every node it was given, whatever `runsOn` says; a capability it lacks is what stops one. */
function hostedHere(registration: DefinitionNodeRegistration): DefinitionNodeRegistration {
  if (registration.definition.runsOn === 'portable') return registration;
  return { ...registration, definition: { ...registration.definition, runsOn: 'portable' } as NodeDefinition };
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

/** A loop's failure as an error on the node it belongs to. */
function blame(error: unknown, inside: PreparedLoop['inside']): unknown {
  if (!(error instanceof LoopFault)) return error;
  const member = error.nodeId === undefined ? undefined : inside.get(error.nodeId);
  return member ? new LoopMemberError(member, new Error(error.message)) : new Error(error.message);
}

/** Puts a loop's outputs on its box, and gives back its members', and what they said, for `Node.execute` to publish. */
function publishLoop(
  box: Node,
  { members, inside }: PreparedLoop,
  valuesOf: (nodeId: string) => Values,
  notices: readonly NodeNotice[],
  dispose: LoopCook<Node>['dispose'],
  published: LoopCook<Node>['published'],
): LoopCook<Node> {
  const cooked = new Map(members.map(member => [member, valuesOf(member.id)]));
  for (const [name, value] of Object.entries(valuesOf(box.id))) {
    box.outputs.find(port => port.name === name)?.setValue(value);
  }
  const said = new Map<Node, Set<string>>();
  for (const { node: id, message } of notices) {
    const node = inside.get(id) ?? box;
    said.set(node, (said.get(node) ?? new Set()).add(message));
  }
  return new LoopCook(cooked, dispose, published, said);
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
  const prepared = await prepareLoop(box, graph, attachedTo, signal);
  loopPlaces.delete(box);
  if (loopWorkers.on && !loopWorkers.failed) {
    const move = mayMove(box, prepared);
    if (move === 'yes') {
      loopPlaces.set(box, 'In the background');
      const cooked = await cookInWorker(box, graph, prepared, signal, look);
      if (cooked) return cooked;
      signal?.throwIfAborted();
      loopPlaces.set(box, 'On the page: it could not run in the background');
    } else loopPlaces.set(box, `On the page: ${move.nodeId} ${move.reason}`);
  }
  return cookOnPage(box, graph, prepared, attachedTo, signal, texturesOf, look);
}

/** Nothing means the loop has to cook on the page after all. */
async function cookInWorker(box: Node, graph: GraphHost<Node>, prepared: PreparedLoop, signal: AbortSignal | null, look: boolean): Promise<LoopCook<Node> | undefined> {
  const thread = loopThreadOf(graph);
  if (!thread) throw new Error('the graph was closed');
  const result = await thread.run({ ...prepared.plan, look }, signal);
  signal?.throwIfAborted();
  if (!result) return undefined;
  if (result.kind === 'error') throw unpackError(result.error);
  if (result.kind === 'fault') throw blame(new LoopFault(result.text, result.nodeId), prepared.inside);
  const publish: LoopCook<Node>['published'] = counts => showPasses(box, prepared, counts ?? result.last, result.shown);
  if (look) return new LoopCook(new Map(), () => {}, publish);
  return publishLoop(box, prepared, id => result.values.get(id) ?? {}, result.notices, () => {}, publish);
}

async function cookOnPage(
  box: Node,
  graph: GraphHost<Node>,
  prepared: PreparedLoop,
  attachedTo: (node: Node) => AttachedDefinition | undefined,
  signal: AbortSignal | null,
  texturesOf: (graph: GraphHost<Node>) => Promise<GraphHost<Node>['textures']>,
  look: boolean,
): Promise<LoopCook<Node>> {
  const { plan, inside, registrations } = prepared;
  const modules = new Map([...planModules(plan), ...[...registrations].map(([id, registration]) => [id, hostedHere(registration)] as const)]);
  const wiresTextures = [...modules.values()].some(({ definition }) => hasTexturePorts(definition));
  const textures = wiresTextures ? await texturesOf(graph) : undefined;
  if (textures === null) throw new Error('the graph was closed');
  signal?.throwIfAborted();

  const stop = new AbortController();
  const abort = (): void => stop.abort(signal?.reason);
  let loop: OpenLoop | undefined;
  let watch: ReturnType<typeof watchPasses> | undefined;
  let unroot: (() => void) | undefined;
  try {
    const opened = loop = await openLoop(plan, {
      resolve: id => modules.get(id),
      capabilitiesOf: id => {
        const node = inside.get(id);
        const capabilities = node && attachedTo(node)?.capabilities;
        return look ? lookOnly(capabilities) : capabilities;
      },
      ...(textures ? { textures: textures.forRun(box, inside) } : {}),
    });
    const passes = watch = watchPasses(box, prepared, opened.valuesOf);
    // Set only when the values were put on the nodes. A cook superseded after its run ends never gets there.
    let published = false;
    const publish = (counts?: Parameters<typeof passes.publish>[0]): void => { published = true; passes.publish(counts); };
    unroot = textures?.forRun(box, inside).addRoots(() => passes.held());
    signal?.addEventListener('abort', abort);
    const fault = await opened.run(stop.signal, pass => {
      passes.pass(pass);
      if (look && passes.found) stop.abort();
    });
    signal?.throwIfAborted();
    // Values nobody published must not keep their pictures pinned.
    const dispose = (): void => { if (!published) passes.drop(); unroot?.(); opened.dispose(); };
    if (look && passes.found) return new LoopCook(new Map(), dispose, publish);
    if (fault) throw fault;
    if (look) return new LoopCook(new Map(), dispose, publish);
    return publishLoop(box, prepared, opened.valuesOf, opened.notices, dispose, publish);
  } catch (error) {
    watch?.drop();
    unroot?.();
    loop?.dispose();
    throw blame(error, inside);
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}
