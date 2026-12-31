import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { loadTypescript } from './typescriptLazy.js';
import { build } from 'esbuild';
import { CAPABILITIES_BY_ENVIRONMENT, type Diagnostic, type NodeDefinition } from '../../packages/contracts/src/index.js';
// Not the barrel: esbuild keeps every module it re-exports that any lazy node uses, so all commands would load them.
import { createRuntime, PREFLIGHT_WARNING_CODES } from '../../packages/runtime/src/runtime.js';
import { builtinNodeRegistration } from '../../packages/runtime/src/builtins/index.js';
import { headlessBuiltin, headlessBuiltinRegistrations } from './headlessBuiltins.js';
import { createNodeRuntimeHost } from '../../packages/runtime/src/node.js';
import { extractNodeDefinition } from '../../packages/runtime/src/definition/extract.js';
import { validateNodeModuleArchitecture } from '../../packages/runtime/src/definition/architecture.js';
import { frameRange } from '../../packages/runtime/src/animation/index.js';
import type { DefinitionNodeRegistration, LoadedCascadeGraph, RuntimeHost } from '../../packages/runtime/src/types.js';
import { ProjectRoot } from '../../server/src/project.js';
import { derivativeOfGraph, projectRootOf } from '../../server/src/derivatives.js';
import { isImportedLayer, projectNodeLayers } from '../../server/src/nodeSources.js';
import { libPinsPlugin } from '../../server/src/libPins.js';
import { writeFileAtomic } from '../../server/src/atomicWrite.js';
import { nodeModuleDir } from '../../server/src/nodeVersions.js';
import { createNodeFileCapability, setModuleReads } from './nodeFiles.js';
import { createNodeAssetCapability } from './nodeAssets.js';
import { autoCacheEnabled, autoCacheMinMs, createNodeCacheStore } from './nodeCacheStore.js';
import { copyImageFile, settleProjectImages } from './headlessIo.js';
import { imagePath, sequenceFileName, sequenceWidth } from './sequence.js';
import { outDirectory, planImageOutputs, runBounded, SAVE_LANES, unknownNodes } from './imageOutputs.js';
import { createDawnGpuHost } from './headlessGpu.js';
import { createDawnPixelBackend } from './gpuRunBackend.js';
import { createGpuRuns } from '../../packages/runtime/src/builtins/image/gpuRuns.js';
import type { GpuRuns } from '../../packages/runtime/src/gpuRuns.js';
import type { GpuHost } from '../../packages/runtime/src/gpu.js';
import { nodeShapeWarnings, reportNodeShape } from './nodeShape.js';
import { cpuLaneLimit, ioLaneLimit, noteIoActive } from './projectStages.js';
import { hearNotices, traceNodeScope } from './runTrace.js';
import { resolveGraphAliases } from './nodeAliases.js';
import { retiredTypeWarnings } from '../../packages/runtime/src/aliases.js';
import { assertLibrariesDeclared } from './projectLibraries.js';
import { explainMissingPackage } from './missingPackage.js';
import { assertPreflight } from './preflight.js';
import { readSharedEnv } from './keyResolution.js';
import { setSharedEnvReader } from '../../packages/runtime/src/builtins/gen/platform.js';

// Headless runs read the shared key store; the runtime, which also ships in browser bundles, cannot name it.
setSharedEnvReader(() => readSharedEnv());

/**
 * How a headless run executes: values trusted rather than walked (see
 * RuntimeValuePolicy), and as many independent nodes cooking at once as
 * `cpuLaneLimit` (Python calls and `ioBound` nodes have their own limits),
 * each cook's async work tagged with its node for the trace.
 */
function headlessExecution(host: RuntimeHost, keep: readonly string[] = []) {
  return {
    values: 'trust' as const,
    concurrency: cpuLaneLimit(),
    ioLanes: ioLaneLimit(),
    onIoActive: noteIoActive,
    nodeScope: traceNodeScope,
    ...gpuRunsOption(host, keep),
  };
}

/**
 * `cascade run --gpu-runs` (CASCADE_GPU_RUNS=1): chains of image nodes cook as
 * one GPU run on the project's Dawn device, falling back to libvips step by
 * step. Opt-in; the nodes `--node` and `--out-node` name always exist as
 * outputs, so they are never fused away.
 */
function gpuRunsOption(host: RuntimeHost, keep: readonly string[]): { gpuRuns?: GpuRuns } {
  if (process.env.CASCADE_GPU_RUNS !== '1') return {};
  const gpu = host.capabilities.gpu as GpuHost | undefined;
  return {
    gpuRuns: createGpuRuns({
      backend: gpu ? createDawnPixelBackend(gpu) : null,
      keep: new Set(keep),
      onFallback: (reason, nodeId) => console.warn(`GPU runs: ${nodeId} cooked on libvips (${reason})`),
    }),
  };
}

interface ProjectNode {
  id: string;
  module?: string;
  type?: string;
  source?: unknown;
  inputs?: unknown;
  outputs?: unknown;
  props?: Record<string, unknown>;
}

interface PreparedGraph {
  registrations: DefinitionNodeRegistration[];
  deterministic: Set<string>;
  /**
   * Modules named by the document with no file behind them, and the paths
   * looked for. See `unresolvedModule`.
   */
  unresolved: Diagnostic[];
  /** `node/deprecated-type` lines, one per place a retired type is declared. */
  retired: string[];
  /** Advice on node size and mixed jobs; printed by `check` only. See ./nodeShape.ts. */
  shape: Diagnostic[];
}

/**
 * The one place the CLI's host is built, used by `run`, `validate` and
 * `check` alike.
 *
 * It exists because they used to differ. `run` passed `shell` and `assets`;
 * the two static commands passed nothing and never asked a host anything —
 * so a graph whose node declared a capability could pass both and fail on
 * the first run. A validator that constructs a different host from the runner
 * is not validating the run.
 */
export function createProjectHost(file: string, registrations: DefinitionNodeRegistration[]): RuntimeHost {
  const project = ProjectRoot.forGraph(file);
  const host = createNodeRuntimeHost({
    modules: resolver(registrations),
    shell: project.shell as never,
    // `assets` is the browser's alone until it is given here, and
    // `cascade.geo.SvgExport` declares it — so an export graph passed both
    // `validate` and `check` and then refused to run. See ./nodeAssets.ts
    // for where the file lands and why.
    assets: createNodeAssetCapability(project),
    // Same reason as `assets` above, found the same way: `files` was valid in
    // the contract and installed by nobody, so a node declaring it ran with
    // `undefined` — and the workaround that worked was an undeclared `node:fs`
    // import, which is the invisible version of the thing declarations exist
    // to make visible. See ./nodeFiles.ts for the containment rules.
    files: createNodeFileCapability(project),
    gpu: createDawnGpuHost(),
  });
  return Object.assign(host, { graphFile: path.resolve(file), ...(autoCacheEnabled() ? { cache: createNodeCacheStore(file), autoCache: { minMs: autoCacheMinMs() } } : {}) });
}

/**
 * Loads the graph against the host that would run it and reports what the host
 * cannot supply. The rules are the runtime's own preflight — the same code
 * `run` throws from — so the two cannot drift.
 */
async function preflightAgainstRunHost(
  file: string,
  registrations: DefinitionNodeRegistration[],
  document: any,
): Promise<void> {
  // A graph with no project directory around it cannot be checked against the
  // host that would run it, because that host is built out of the project. Say
  // so and fall back to the structural load. Skipping the check silently is
  // how a checker gets trusted while blind, which is the whole subject here.
  let host: RuntimeHost;
  let checkable = true;
  try {
    host = createProjectHost(file, registrations);
  } catch (error) {
    console.warn(`Capability check skipped: ${error instanceof Error ? error.message : error}`);
    host = createNodeRuntimeHost({ modules: resolver(registrations) });
    checkable = false;
  }
  const runtime = createRuntime({ host, nodes: registrations });
  let diagnostics: readonly Diagnostic[] = [];
  try {
    const graph = await runtime.load(document);
    if (checkable) diagnostics = graph.preflight();
  } finally {
    await runtime.dispose();
    await disposeProjectGpu(host);
  }
  if (!diagnostics.length) return;
  const { errors, warnings } = classifyPreflight(diagnostics);
  reportPreflightWarnings(host, warnings);
  if (!errors.length) return;
  const bundleOnly = errors.every((item) => item.code.startsWith('runtime/bundle-'));
  throw new Error([
    bundleOnly
      ? 'Bundle fields do not match what their producers declare:'
      : `This graph cannot run on the ${host.environment} host that "cascade run" uses:`,
    ...errors.map(line),
    ...capabilityAdvice(host, errors),
  ].join('\n'));
}

function reportPreflightWarnings(
  host: RuntimeHost,
  warnings: readonly Diagnostic[],
): void {
  // Two warnings with opposite meanings, so they cannot share a heading. An
  // environment mismatch says the checker cannot see this graph; a stray
  // `params` array says the graph loaded wrong and will run anyway.
  const elsewhere = warnings.filter((item) => item.code === 'runtime/preflight-environment');
  // Both halves of a botched move share this heading, because from the
  // author's side they are one thing: a value that is not where the runtime
  // looks. `stray-params` is the leftover, `unknown-props` is the value that
  // arrived under a name nothing declares.
  const lossy = warnings.filter((item) => ['runtime/stray-params', 'runtime/unknown-props'].includes(item.code));
  for (const item of warnings) if (item.code === 'runtime/unchecked-type') console.warn(line(item).trim());
  if (elsewhere.length) {
    console.warn([
      `Not checkable here — ${elsewhere.length === 1 ? 'one node' : `${elsewhere.length} nodes`} in this graph target${elsewhere.length === 1 ? 's' : ''} another host:`,
      ...elsewhere.map(line),
      `  The CLI runs the ${host.environment} host, so "cascade run" cannot run this graph. Nothing above says the graph is wrong.`,
    ].join('\n'));
  }
  if (lossy.length) {
    console.warn([
      `Stored values were dropped on load — ${lossy.length === 1 ? 'one node' : `${lossy.length} nodes`}:`,
      ...lossy.map(line),
      `  This graph will run, on the defaults, and look like it worked.`,
    ].join('\n'));
  }
}

function line(item: Diagnostic): string {
  return `  ${item.code}${item.path ? ` [${item.path}]` : ''}: ${item.message}`;
}

/**
 * Which preflight diagnostics stop a run and which only need saying.
 *
 * The static warning codes live in the runtime beside the diagnostics they
 * classify. Execution is stricter: a server run still rejects a browser node,
 * while a static server-side check reports that host mismatch as a limit of
 * the checker rather than a malformed graph.
 *
 * A node saying `runsOn: 'portable'` or `'server'` claims this host can run
 * it. If it then needs a capability the host has not installed, the node has
 * contradicted itself and that is an error.
 */
export function classifyPreflight(diagnostics: readonly Diagnostic[]): {
  readonly errors: readonly Diagnostic[];
  readonly warnings: readonly Diagnostic[];
} {
  return {
    errors: diagnostics.filter((item) => !PREFLIGHT_WARNING_CODES.has(item.code)),
    warnings: diagnostics.filter((item) => PREFLIGHT_WARNING_CODES.has(item.code)),
  };
}

/**
 * One line per capability the host is missing, saying where it would come
 * from. Which host owns a capability is read from the contract; whether this
 * host installed it is read from the host. Neither half is written down here,
 * because a hardcoded availability list is what produced the bug.
 */
function capabilityAdvice(host: RuntimeHost, diagnostics: readonly Diagnostic[]): string[] {
  const missing = [...new Set(diagnostics
    .filter((item) => item.code === 'runtime/missing-capability')
    .map((item) => /Missing capability (\w+)/.exec(item.message)?.[1] ?? '')
    .filter(Boolean))];
  if (!missing.length) return [];
  const hostCapabilities = CAPABILITIES_BY_ENVIRONMENT[host.environment] ?? [];
  return missing.map((name) => hostCapabilities.includes(name as never)
    ? `  ${name}: declared in @cascade/contracts but not installed by the host — drop it from the definition, or install it where the host is built (createProjectHost, src/cli/projectRuntime.ts).`
    : `  ${name}: a ${environmentOwning(name)} capability. The CLI runs the ${host.environment} host, so no CLI run can supply it.`);
}

function environmentOwning(capability: string): string {
  const owners = Object.entries(CAPABILITIES_BY_ENVIRONMENT)
    .filter(([, names]) => (names as readonly string[]).includes(capability))
    .map(([environment]) => environment);
  return owners.length ? owners.join('/') : 'unknown';
}

/**
 * Print the modules with no file behind them, before any command's own
 * branching swallows the question.
 *
 * It has to be here rather than beside the preflight warnings, because those
 * are never reached on the graphs that need this most: `check` throws on a
 * dynamic module and `validate` hands a dynamic document to a different
 * validator, so an unconverted sketch leaves by a door that never printed
 * anything.
 */
/**
 * Report the nodes naming a module with no file, and say whether that is fatal.
 *
 * The warning itself is not new — what was missing is that it did not reach the
 * *outcome*. `validate` printed the list and then said "Graph validation
 * passed!", so a typo and a legacy node were indistinguishable in the one thing
 * a script reads: the exit code. Marcus asked for this to be fixed on
 * 2026-09-12.
 *
 * It stays a warning by default and `--strict` makes it an error, which is the
 * shape `runtime/stray-params` took and the shape that worked. The reasoning
 * from 2026-09-08 still holds while the cutover runs: an unconverted sketch
 * must keep validating, because working in mixed graphs all day is exactly what
 * converting them means. **When the dynamic path is deleted, the default
 * flips** — at that point a module with no file can only be a typo.
 *
 * Returns the count so the caller can qualify its own success line rather than
 * contradict the warning it just printed.
 */
function reportPrepared(prepared: PreparedGraph, strict = false): number {
  for (const warning of prepared.retired) console.warn(warning);
  if (!prepared.unresolved.length) return 0;
  const count = prepared.unresolved.length;
  /**
   * Modules, not nodes — `prepare` dedupes by module id, so two nodes of the
   * same missing module are one entry. The old wording said "2 nodes name
   * modules" while counting one, which is a small lie in the one message whose
   * whole job is to be exact about what is missing.
   */
  const summary = [
    `${count === 1 ? 'One module has no file' : `${count} modules have no file`}:`,
    ...prepared.unresolved.map(line),
  ].join('\n');
  if (strict) throw new Error(summary);
  console.warn(summary);
  return count;
}

/**
 * The document as the runtime should see it: renamed and folded modules and old
 * prop spellings resolved, one `node/deprecated-alias` warning per old id. The
 * file on disk is untouched (`cascade check --fix` rewrites it).
 */
async function aliased(file: string, document: any): Promise<any> {
  const resolved = await resolveGraphAliases(file, document, moduleDefinitions);
  for (const warning of resolved.warnings) console.warn(warning);
  return resolved.document;
}

function usesDeterministicHost(document: any, prepared: PreparedGraph): boolean {
  const nodes = Array.isArray(document?.nodes) ? document.nodes as ProjectNode[] : [];
  const deterministicCount = nodes.filter((node) => prepared.deterministic.has(moduleId(node))).length;
  if (!nodes.length || deterministicCount === 0) return false;
  if (deterministicCount !== nodes.length) {
    throw new Error('Mixed deterministic and dynamic graphs are not executable until the bounded legacy adapter is implemented');
  }
  return true;
}

export async function validateProjectGraph(
  file: string,
  document: any,
  strict = false,
): Promise<number> {
  document = await aliased(file, document);
  await assertLibrariesDeclared(file, document);
  const prepared = await prepare(file, document, false);
  const unresolved = reportPrepared(prepared, strict);
  const nodes = document.nodes as ProjectNode[];
  if (nodes.some((node) => !prepared.deterministic.has(moduleId(node)))) {
    validateDynamicDocument(document);
    return unresolved;
  }
  await preflightAgainstRunHost(file, prepared.registrations, document);
  return unresolved;
}

export async function checkProjectGraph(
  file: string,
  document: any,
  strict = false,
): Promise<number> {
  document = await aliased(file, document);
  await assertLibrariesDeclared(file, document);
  const prepared = await prepare(file, document, false);
  const unresolved = reportPrepared(prepared, strict);
  const nodes = document.nodes as ProjectNode[];
  const dynamic = [...new Set(nodes
    .map(moduleId)
    .filter((id) => id && !prepared.deterministic.has(id)))];
  if (dynamic.length) {
    throw new Error(`Static check requires definition-v1 modules; dynamic modules: ${dynamic.join(', ')}`);
  }
  assertPreflight(file, document, prepared.registrations);
  await preflightAgainstRunHost(file, prepared.registrations, document);
  reportNodeShape(prepared.shape);
  return unresolved;
}

/** Lets a caller follow a loaded graph's events, e.g. to write a run trace. */
export type GraphObserver = (graph: LoadedCascadeGraph) => (() => void) | void;

export async function runDeterministicProjectGraph(
  file: string,
  document: any,
  entryNode?: string,
  observe?: GraphObserver,
  /** Called after a completed run, before the runtime is disposed: saving outputs, checking assertions. */
  afterRun?: (graph: LoadedCascadeGraph) => Promise<void>,
  /** Nodes whose outputs are saved (`--node`, `--out-node`); GPU run fusion never absorbs them. Defaults to the entry node. */
  keep: readonly string[] = entryNode ? [entryNode] : [],
): Promise<boolean> {
  document = await aliased(file, document);
  const prepared = await prepare(file, document, true);
  reportPrepared(prepared);
  if (!usesDeterministicHost(document, prepared)) return false;
  assertPreflight(file, document, prepared.registrations);

  const host = createProjectHost(file, prepared.registrations);
  const runtime = createRuntime({
    host,
    nodes: prepared.registrations,
    // A run trusts what its nodes hand over instead of walking it to freeze
    // (Studio and `cook` keep `"freeze"`), and overlaps independent stages.
    ...headlessExecution(host, keep),
  });
  let graph: LoadedCascadeGraph | undefined;
  try {
    graph = await runtime.load(document);
    hearNotices(graph);
    observe?.(graph);
    // The run path warns too, and it has to: `assertPreflight` throws only on
    // what stops a run, so a stray-`params` graph cooks on its defaults, and a
    // warning printed by `check` and not by `run` is a warning nobody reads.
    //
    // But only the document-level one. An environment mismatch is a warning to
    // a *checker*, whose reach is the thing in question, and an error to a
    // *run*, which is about to refuse — printing "nothing above says the graph
    // is wrong" here would be a lie told a line before the exception that
    // contradicts it.
    reportPreflightWarnings(
      host,
      classifyPreflight(graph.preflight()).warnings
        .filter((item) => item.code !== 'runtime/preflight-environment'),
    );
    // Only leaf outputs are saved when nothing is named, so a node that only feeds cache hits need not cook.
    const result = await graph.run(entryNode ? { target: { kind: 'node', nodeId: entryNode } } : keep.length ? {} : { skipHitCones: true });
    if (result.status !== 'completed') {
      throw new Error(result.diagnostics.map((item) => item.message).join('\n') || `Graph ${result.status}`);
    }
    // Whatever reads the outputs next may read them as files.
    await settleProjectImages({ root: ProjectRoot.forGraph(file).root });
    await afterRun?.(graph);
    return true;
  } finally {
    try { await runtime.dispose(); }
    finally { await disposeProjectGpu(host); }
  }
}

/**
 * Cook a definition-v1 project graph headlessly and hand back what it made:
 * the outputs of one node, or of every node. Used by `cascade freeze` and
 * `cascade run --write`, which need values rather than a side effect.
 */
export type CookedGraph = { outputs: Map<string, ReadonlyMap<string, unknown>>; assets?: { read(ref: any, options: any): Promise<Uint8Array> } };

/** A loaded graph that can be cooked more than once; `reuse` keeps what an earlier cook left unchanged. */
export interface OpenProjectGraph {
  /** Writes props (`node.prop` keys) into the loaded graph; false when one cannot be set live (structural), so the caller reloads. */
  setProps(set: Record<string, unknown>): Promise<boolean>;
  cook(target?: string, options?: { frame?: number; reuse?: boolean }): Promise<CookedGraph>;
  dispose(): Promise<void>;
}

export async function openProjectGraph(file: string, document: any, observe?: GraphObserver): Promise<OpenProjectGraph> {
  document = await aliased(file, document);
  const prepared = await prepare(file, document, true);
  reportPrepared(prepared);
  if (!usesDeterministicHost(document, prepared))
    throw new Error('This graph mixes execution styles or uses dynamic modules; only definition-v1 graphs can be cooked for their values');
  const host = createProjectHost(file, prepared.registrations);
  const runtime = createRuntime({ host, nodes: prepared.registrations });
  let graph: LoadedCascadeGraph;
  try {
    graph = await runtime.load(document);
    hearNotices(graph);
    observe?.(graph);
  } catch (error) {
    try { await runtime.dispose(); }
    finally { await disposeProjectGpu(host); }
    throw error;
  }
  return {
    async setProps(set) {
      for (const [key, value] of Object.entries(set)) {
        const dot = key.lastIndexOf('.');
        try { await graph.setProp(key.slice(0, dot), key.slice(dot + 1), value); }
        catch { return false; }
      }
      return true;
    },
    async cook(target, options = {}) {
      const result = await graph.run({
        ...(target ? { target: { kind: 'node' as const, nodeId: target } } : {}),
        ...(options.frame === undefined ? {} : { frame: options.frame }),
        ...(options.reuse ? { reuse: true } : {}),
      });
      if (result.status !== 'completed')
        throw new Error(result.diagnostics.map((item) => item.message).join('\n') || `Graph ${result.status}`);
      await settleProjectImages({ root: ProjectRoot.forGraph(file).root });
      const outputs = new Map<string, ReadonlyMap<string, unknown>>();
      for (const node of graph.inspect().nodes) outputs.set(node.id, new Map(graph.getOutputs(node.id)));
      return { outputs, assets: (host as any).capabilities?.assets };
    },
    async dispose() {
      try { await runtime.dispose(); }
      finally { await disposeProjectGpu(host); }
    },
  };
}

export async function cookProjectGraph(
  file: string,
  document: any,
  target?: string,
  observe?: GraphObserver,
  /** `frame`: cook a timeline graph at that frame instead of its first. */
  options: { frame?: number } = {},
): Promise<CookedGraph> {
  const open = await openProjectGraph(file, document, observe);
  try {
    return await open.cook(target, options);
  } finally {
    await open.dispose();
  }
}

export interface DeterministicFrameRenderOptions {
  start: number;
  end: number;
  step?: number;
  /** Frame rate to evaluate at, for `$FPS` and `$T`. */
  fps?: number;
  /** Sequence directory, project-relative. */
  out: string;
  entryNode?: string;
  /** `--node`, repeatable. Supersedes `entryNode` when both are given. */
  nodes?: readonly string[];
  /** `--out-node`, repeatable: mid-graph nodes whose image outputs are saved as well. */
  outNodes?: readonly string[];
  verbose?: boolean;
  signal?: { readonly aborted: boolean };
  observe?: GraphObserver;
  /** Cook every node on every frame (`--fresh`) instead of only what changed. */
  fresh?: boolean;
  /**
   * The frames to render, when not simply `start`-`end` by `step`: a render
   * worker pulls its frames from the coordinator one batch at a time. `start`
   * and `end` still fix the sequence's digit width, so every worker names its
   * files the way a serial run would.
   */
  frameSource?: Iterable<number> | AsyncIterable<number>;
  /** Called after each frame is on disk, with the file each output node wrote
   *  (`source`, project-relative) and the sequence file it was copied to. */
  onFrame?: (frame: RenderedFrame) => void | Promise<void>;
}

export interface RenderedFrame {
  frame: number;
  outputs: { nodeId: string; port?: string; source: string; file: string }[];
  durationMs: number;
}

export interface DeterministicFrameRenderResult {
  frames: number[];
  /** Written files, project-relative, in the order they were written. */
  files: string[];
  aborted: boolean;
  fps: number;
  durationMs: number;
  gpu?: { renderer: 'dawn'; adapter: Readonly<{ vendor: string; architecture: string; device: string; description: string }> };
}

/**
 * Render a frame sequence from a definition-v1 graph.
 *
 * `--frames` used to refuse this outright — *"this graph is definition-v1 and
 * runs through the deterministic runtime"* — which was true and was also the
 * whole problem: the preferred node style was the one that could not be
 * animated offline. It could not because the runtime had no clock and no
 * answer for a bound parameter, both of which it now has, so the frame is
 * simply a value each run states.
 *
 * Returns null when the graph is not fully deterministic, so the caller falls
 * through to the dynamic path rather than this deciding for it.
 *
 * There is no fixpoint pass here, and there should not be. The deterministic
 * runtime executes the whole graph on every run in dependency order — it has
 * no dirty state to be one frame behind with, which is the fault
 * `cookUntilSettled` exists to prevent on the other host.
 */
export async function renderDeterministicProjectFrames(
  file: string,
  document: any,
  options: DeterministicFrameRenderOptions,
): Promise<DeterministicFrameRenderResult | null> {
  document = await aliased(file, document);
  const prepared = await prepare(file, document, true);
  reportPrepared(prepared);
  if (!usesDeterministicHost(document, prepared)) return null;
  assertPreflight(file, document, prepared.registrations);

  const project = ProjectRoot.forGraph(file);
  const host = createProjectHost(file, prepared.registrations);
  const runtime = createRuntime({
    host,
    nodes: prepared.registrations,
    // Every frame hands over fresh values; walking them to freeze was most
    // of a big-array frame. Independent stages (the morph's four renders)
    // cook side by side on the stage pool.
    ...headlessExecution(host, [...(options.nodes?.length ? options.nodes : options.entryNode ? [options.entryNode] : []), ...(options.outNodes ?? [])]),
  });
  let graph: LoadedCascadeGraph | undefined;
  const width = sequenceWidth(options.end);
  const frames: number[] = [];
  const files: string[] = [];
  let aborted = false;
  const { clearPartial, markPartial } = await import('./sequenceMark.js');
  const marked = new Set<string>();
  let gpu: DeterministicFrameRenderResult['gpu'];
  const started = performance.now();

  try {
    graph = await runtime.load(document);
    hearNotices(graph);
    options.observe?.(graph);
    reportPreflightWarnings(host, classifyPreflight(graph.preflight()).warnings);
    /** `--node`, repeatable. `entryNode` is the older single-valued spelling. */
    const targets = options.nodes?.length
      ? options.nodes
      : options.entryNode ? [options.entryNode] : [];
    const extra = options.outNodes ?? [];
    const out = outDirectory(options.out, (relative) => project.resolve(relative));
    await fs.mkdir(out.directory, { recursive: true });
    const missing = unknownNodes(graph, [...targets, ...extra]);
    if (missing.length) throw new Error(`No node ${missing.map((id) => `"${id}"`).join(', ')} in this graph (--node/--out-node take node ids; cascade graph read lists them).`);
    // The graph's shape is fixed for the run: plan which ports to save once,
    // then read just those outputs per frame.
    const imageOutputs = planImageOutputs(graph, { nodes: targets, extra });
    /** An Export Batch is the graph's output: it writes its own files, so a frame with no image port left over is a finished frame. */
    const exportsItself = !targets.length && !extra.length
      && (document.nodes as ProjectNode[]).some((node) => moduleId(node) === 'cascade.image.ExportBatch');
    for await (const frame of options.frameSource ?? frameRange(options.start, options.end, options.step ?? 1)) {
      const frameStarted = performance.now();
      if (options.signal?.aborted) {
        aborted = true;
        break;
      }
      // The last frame's cache entries are whole before this frame looks for hits.
      await graph.settleCacheWrites();
      const result = await graph.run({
        frame,
        // The entries are written while this frame's outputs are saved (the final encode is the long part).
        deferCacheWrites: true,
        /**
         * Only what this frame changed cooks: a node whose props (time
         * reaches nodes through props) and inputs are unchanged, and that
         * nothing which cooked this frame feeds, keeps its outputs from the
         * last frame. Strict, so an upstream that re-ran is never trusted on
         * equal values. The morph's Moments and Match cook once per film.
         */
        ...(options.fresh ? {} : { reuse: 'strict' as const }),
        ...(options.fps === undefined ? {} : { fps: options.fps }),
        /**
         * One named node narrows the COOK as well as the output, because the
         * runtime can walk back from a single target. Several cannot be
         * expressed as one target, so the graph cooks whole and only the saving
         * narrows — which is still the bulk of the win when the outputs are
         * 18 MB PNGs.
         */
        ...(targets.length === 1 && !extra.length
          ? { target: { kind: 'node' as const, nodeId: targets[0]! } }
          : {}),
      });
      if (result.status !== 'completed') {
        throw new Error(
          `frame ${frame} ${result.status} — ${result.diagnostics.map((item) => item.message).join('; ') || 'no diagnostics'}`,
        );
      }

      const outputs = imageOutputs.collect();
      if (!outputs.length && exportsItself) {
        frames.push(frame);
        await options.onFrame?.({ frame, outputs: [], durationMs: performance.now() - frameStarted });
        if (options.verbose) console.log(`  frame ${frame} (written by Export Batch)`);
        continue;
      }
      if (!outputs.length) {
        throw new Error(
          targets.length || extra.length
            ? `No image output on ${[...targets, ...extra].join(', ')} — check that the node has an image output (or a Null passing one).`
            : 'No image output to save: the graph has no unconsumed image port. '
              + 'Name the node to render with --node, or a mid-graph one to save as well with --out-node.',
        );
      }
      const written: RenderedFrame['outputs'] = [];
      const saves: (() => Promise<void>)[] = [];
      for (const output of outputs) {
        const source = imagePath(output.value);
        if (!source) continue;
        const name = sequenceFileName(output.nodeId, frame, source, width, output.shared ? output.port : undefined);
        const relative = source.replace(/^\.?\//, '');
        // From the pixels when the run still holds them (full compression,
        // no wait for the file written behind), else a copy of the file.
        saves.push(() => copyImageFile(project, relative, path.join(out.directory, name)));
        files.push(out.spell(name));
        written.push({ nodeId: output.nodeId, port: output.port, source: relative, file: out.spell(name) });
      }
      for (const { nodeId, port, file } of written) {
        if (marked.has(nodeId + port)) continue;
        marked.add(nodeId + port);
        await markPartial(path.resolve(project.root, file), options);
      }
      await runBounded(saves, SAVE_LANES);
      frames.push(frame);
      await options.onFrame?.({ frame, outputs: written, durationMs: performance.now() - frameStarted });
      if (options.verbose) console.log(`  frame ${frame}`);
    }
    // Intermediates are written behind the frames; the run ends with them and the cache entries on disk.
    await graph.settleCacheWrites();
    await settleProjectImages(project);
    // A render worker holds only part of the range: cascade render clears the mark.
    if (!aborted && !options.frameSource) await clearPartial(files.map((file) => path.resolve(project.root, file)), options);
    // CPU graphs never initialize the lazy optional GPU host.
    try { gpu = { renderer: 'dawn', adapter: host.capabilities.gpu!.adapterInfo }; }
    catch { /* No GPU node was executed. */ }
  } finally {
    try {
      await graph?.settleCacheWrites().catch(() => {});
      await runtime.dispose();
    } finally { await disposeProjectGpu(host); }
  }

  return { frames, files, aborted, fps: graph!.getFps(), durationMs: performance.now() - started, ...(gpu ? { gpu } : {}) };
}

async function disposeProjectGpu(host: RuntimeHost): Promise<void> {
  await (host.capabilities.gpu as ReturnType<typeof createDawnGpuHost> | undefined)?.dispose();
}

export async function inspectProjectGraph(file: string, document: any) {
  document = await aliased(file, document);
  const prepared = await prepare(file, document, false);
  reportPrepared(prepared);
  const registrations = new Map(
    [...headlessBuiltinRegistrations, ...prepared.registrations].map((item) => [item.moduleId, item]),
  );
  const nodes = (document.nodes as ProjectNode[]).map((node) => {
    const id = moduleId(node);
    return {
      id: node.id,
      module: id,
      classification: prepared.deterministic.has(id) ? 'definition-v1' : 'dynamic',
      ...(prepared.deterministic.has(id) ? { definition: registrations.get(id)?.definition } : {}),
    };
  });
  return {
    file: path.resolve(file),
    version: document.version ?? null,
    deterministic: nodes.length > 0 && nodes.every((node) => node.classification === 'definition-v1'),
    nodes,
    connections: Array.isArray(document.connections) ? document.connections.length : 0,
  };
}

async function prepare(file: string, document: any, compileExecutors: boolean): Promise<PreparedGraph> {
  if (!document || typeof document !== 'object' || !Array.isArray(document.nodes)) {
    throw new Error('Graph document must contain a nodes array');
  }
  // Not a ProjectRoot: a graph whose folder does not exist yet still validates.
  const projectRoot = projectRootOf(path.resolve(file));
  const nodeLayers = projectNodeLayers(projectRoot, derivativeOfGraph(projectRoot, path.resolve(file)));
  const registrations: DefinitionNodeRegistration[] = [];
  const deterministic = new Set<string>();
  const seen = new Set<string>();
  const unresolved: Diagnostic[] = [];
  const shape: Diagnostic[] = [];

  for (const node of document.nodes as ProjectNode[]) {
    const id = moduleId(node);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (builtinNodeRegistration(id)) {
      deterministic.add(id);
      continue;
    }
    // Built-ins Studio does not register yet (ContactSheet, cascade.assert.*);
    // the runtime gets them from here.
    const headless = headlessBuiltin(id);
    if (headless) {
      deterministic.add(id);
      registrations.push(headless);
      continue;
    }
    // Where git may still have it: an imported layer is not in `tried`, and a pin may be its node's current version.
    const names = id.startsWith('project.') ? [...new Set([id.slice(8), id.slice(8).replace(/@\d+$/, '')])] : [];
    const places = names.flatMap((name) => nodeLayers.map((layer) => path.resolve(projectRoot, layer, name, 'index.ts')));
    const deletedHint = async (files: readonly string[]) => (await import('./deletedSource.js')).deletedSourceHint(files);
    const resolved = await projectModuleFile(projectRoot, node, id, nodeLayers).catch(async (error: Error) => {
      const hint = (error as { code?: string }).code === 'node/missing-version' && await deletedHint(places);
      if (hint) error.message += ` ${hint}`;
      throw error;
    });
    const moduleFile = resolved.file;
    if (!moduleFile) {
      unresolved.push(unresolvedModule(id, node, resolved.tried, projectRoot, await deletedHint([...resolved.tried, ...places])));
      registrations.push(savedRegistration(id, node));
      continue;
    }

    const source = await fs.readFile(moduleFile, 'utf8');
    const mentionsDefinition = /\bexport\s+const\s+definition\b/.test(source);
    const ts = await loadTypescript();
    const extracted = extractNodeDefinition(source, moduleFile, ts);
    if (!extracted.ok) {
      const reExport = reExportedDefinition(source);
      if (reExport) throw new Error(formatDiagnostic(reExport(moduleFile)));
      if (!mentionsDefinition && extracted.diagnostics.every((item) => item.code === 'definition/missing-export')) {
        registrations.push(savedRegistration(id, node));
        continue;
      }
      throw new Error(extracted.diagnostics.map(formatDiagnostic).join('\n'));
    }
    const architectureDiagnostics = validateNodeModuleArchitecture(source, moduleFile, ts);
    if (architectureDiagnostics.length) {
      throw new Error(architectureDiagnostics.map(formatDiagnostic).join('\n'));
    }
    shape.push(...nodeShapeWarnings(source, moduleFile, ts, id));

    // Instances load executors concurrently. Share this preparation's build so
    // they cannot import the .mjs while another instance is rewriting it.
    let executor: ReturnType<typeof compileExecute> | undefined;
    const compiled = () => executor ??= compileExecute(projectRoot, moduleFile);
    deterministic.add(id);
    registrations.push({
      kind: 'definition-v1',
      moduleId: id,
      definition: extracted.definition,
      loadExecute: compileExecutors
        ? () => compiled().then(({ execute, reads }) => {
          // A server node may read an image input with `node:fs`, the one
          // reader the host cannot make wait, so it starts once every image
          // written behind is on disk. Portable and browser nodes cannot
          // reach the filesystem and keep the in-memory handoff.
          if (extracted.definition.runsOn !== 'server') return execute;
          const settled = async (...args: unknown[]) => {
            await settleProjectImages({ root: projectRoot });
            return execute(...args);
          };
          setModuleReads(settled, reads);
          return settled;
        })
        : async () => { throw new Error('Static validation never loads execute'); },
      ...(compileExecutors ? { loadCode: () => compiled().then(({ code }) => code) } : {}),
    });
  }
  return { registrations, deterministic, unresolved, retired: retiredTypeWarnings(document, registrations), shape };
}

/**
 * Where a project module lives, and — when it does not — every path that was
 * looked for.
 *
 * The paths are returned rather than discarded because `project.Multply` is
 * only obviously a typo once you can see it went looking for
 * `nodes/Multply/index.ts`. Reported by `unresolvedModule`; requested by the
 * session converting the sketches, which is the one that reads these.
 */
export async function projectModuleFile(
  root: string,
  node: ProjectNode,
  id: string,
  layers: readonly string[] = ['nodes'],
): Promise<{ file: string | null; tried: string[] }> {
  const tried: string[] = [];
  const source = node.source;
  if (source && typeof source === 'object' && (source as any).type === 'project' && typeof (source as any).file === 'string') {
    const candidate = path.resolve(root, (source as any).file);
    if (within(root, candidate)) {
      tried.push(candidate);
      if (await exists(candidate)) return { file: candidate, tried };
    }
  }
  if (!id.startsWith('project.')) return { file: null, tried };
  const name = id.slice('project.'.length);
  // A pin (`project.pulse-volume@2`) resolves or throws `node/missing-version`: never a silent fallback.
  const ts = await loadTypescript();
  const candidate = path.resolve(root, nodeModuleDir(root, name, (file) => {
    const extracted = extractNodeDefinition(readFileSync(file, 'utf8'), file, ts);
    return extracted.ok ? extracted.definition.version : undefined;
  }, layers), 'index.ts');
  // Inside the project, or inside an imported node source's nodes/ (cascade.json `nodes.from`).
  if (!within(root, candidate) && !layers.some((layer) => isImportedLayer(layer) && within(layer, candidate))) return { file: null, tried };
  tried.push(candidate);
  return { file: (await exists(candidate)) ? candidate : null, tried };
}

/**
 * A module trying to get its definition from somewhere else, which cannot work.
 *
 * **A re-export cannot carry a `definition`.** Measured, not assumed:
 * `export { definition } from`, `export * from` and an import-then-export all
 * give `definition/missing-export`, and aliasing an imported literal gives
 * `definition/non-literal`. Only a literal in the file itself extracts,
 * because the shape is read statically from this one source — which is the
 * whole point of definition-v1 and the reason `cascade check` can say anything
 * about a node without cooking it.
 *
 * The reason this needs its own diagnostic is that the failure was **silent
 * and total**. A converted node reached through a stub fell into the legacy
 * fallback below, and then: `inspect` reported `classification: "dynamic"` for
 * a definition-v1 node, `validate` passed without a word, and `run` returned
 * `false` and did nothing at all. Every command reported success while the
 * node quietly was not the thing it had just been converted into.
 *
 * A stub re-exporting only `execute` is left alone, because that is the
 * legitimate shape in use today — `cloud-plots` reaches shared nodes that way
 * (a stub rather than a symlink, because `readdir` does not report a symlinked
 * directory as one) and it restates `icon` and `runsOn` locally for exactly
 * this reason. Its own comment states the rule this diagnostic enforces:
 * anything read by a static pass over the file cannot be re-exported. A
 * `definition` is now the third such thing, and the loudest.
 */
function reExportedDefinition(source: string): ((file: string) => Diagnostic) | null {
  const named = /\bexport\s*\{[^}]*\bdefinition\b[^}]*\}\s*from\s*['"]/.test(source);
  const star = /\bexport\s*\*\s*from\s*['"]/.test(source);
  if (!named && !star) return null;
  const what = named
    ? 'this module re-exports `definition` from another file'
    : 'this module has a star re-export and no `definition` of its own';
  return (file) => ({
    phase: 'prepare',
    code: 'definition/re-exported',
    file,
    message: `${what}, and a definition cannot arrive that way — it is read statically from this file. Write the literal here, or keep the stub for \`execute\` only and leave this module dynamic. Without this the node loads as dynamic and every command reports success.`,
  });
}

/**
 * A node naming a module with no file, reported rather than swallowed.
 *
 * `prepare` falls back to a definition synthesised from the ports the document
 * itself saved, which is what keeps a legacy node loadable — and it is also
 * what let `cascade.geo.Circel` validate clean. The fallback stays; the silence
 * does not.
 *
 * It is a warning and not an error, on the ground that decides it: a node with
 * no module file can never run through the deterministic runtime anyway. Its
 * `loadExecute` throws by design and a mixed graph is refused outright, so
 * saying so is never a false alarm — it is only sometimes unwelcome.
 *
 * It was briefly fatal, gated by an allowlist of known legacy module names, and
 * Marcus reverted that on 2026-09-08. The evidence: converting sixty-two nodes
 * across four sketches means working in mixed graphs all day, and as an error
 * an unconverted sketch stops validating at all — which is the one thing you
 * need while converting it. An allowlist of retired module names is also the
 * "configuration that exists only until the cutover finishes" cost, paid as a
 * hardcoded set in core. Both go; the whole warning goes when the dynamic path
 * does.
 */
function unresolvedModule(id: string, node: ProjectNode, tried: readonly string[], root: string, hint: string | null): Diagnostic {
  const relative = tried.map((candidate) => path.relative(root, candidate) || candidate);
  const where = relative.length
    ? `looked for ${relative.join(' and ')}`
    : `no project file is possible for this module id — a project module is named "project.<dir>" or carries a source file`;
  return {
    phase: 'prepare',
    code: 'project/module-not-found',
    path: node.id,
    message: `${id} has no module file — ${where}. Only known legacy modules can use saved-port compatibility, for inspection only; unknown and explicit project modules are rejected${hint ? `. ${hint}` : ''}`,
  };
}

async function compileExecute(projectRoot: string, moduleFile: string) {
  const cache = path.join(projectRoot, '.cascade-cache', 'nodes');
  await fs.mkdir(cache, { recursive: true });
  const output = path.join(cache, `${path.basename(path.dirname(moduleFile))}-${createHash('sha1').update(moduleFile).digest('hex').slice(0, 8)}.mjs`);
  // Built beside the real name and renamed into place: `render --workers`
  // starts several processes that compile the same node at once, and one of
  // them importing another's half-written bundle fails as a syntax error.
  const { fsRecorder, watchBundle } = await import('./fileReads.js');
  const built = await build({
    // The bundle names its files in comments: relative to the project, not to wherever the command ran.
    absWorkingDir: await fs.realpath(projectRoot),
    entryPoints: [moduleFile],
    outfile: output,
    write: false,
    bundle: true,
    packages: 'external',
    platform: 'node',
    target: 'node20',
    format: 'esm',
    sourcemap: 'inline',
    metafile: true,
    plugins: [fsRecorder(), libPinsPlugin(projectRoot), cliImageModule()],
  });
  await writeFileAtomic(output, built.outputFiles[0].contents);
  const address = `${pathToFileURL(output).href}?v=${Date.now()}`;
  const realRoot = await fs.realpath(projectRoot);
  const reads = watchBundle(address, built.outputFiles[0].text, built.metafile, (file) => cliImageSources().includes(path.resolve(realRoot, file)), await loadTypescript());
  const loaded = await import(address)
    .catch((error: unknown) => { throw explainMissingPackage(error, projectRoot, moduleFile); });
  if (typeof loaded.execute !== 'function') throw new Error(`${moduleFile} does not export execute`);
  const { codeIdentity } = await import('./codeIdentity.js');
  setModuleReads(loaded.execute, reads);
  return { execute: loaded.execute, reads, code: await codeIdentity(built.outputFiles[0].text, built.metafile, output) };
}

/**
 * `cascade/image` from the running CLI rather than the project's installed
 * package. Studio's compiler and the editor export already read the shims
 * from Cascade's own install; the CLI externalises packages, so without this
 * a project whose `cascade` dependency predates the module could not cook a
 * portable image node under a CLI that has it. The module holds no state of
 * its own (the font door is a global the CLI installs), so bundling this copy
 * into the node is safe.
 *
 * `cascade/io` likewise, since round 2 (7 Nov): the in-memory image handoff
 * lives in its `saveImage`/`loadBitmap`, and a sketch pinned to an older
 * package would otherwise encode every intermediate with the old path. Its
 * state is the bridge global the CLI installs, so a bundled copy is as safe.
 */
function cliImageModule(): import('esbuild').Plugin {
  const [image, io] = cliImageSources();
  return {
    name: 'cascade-cli-image',
    setup(builder) {
      builder.onResolve({ filter: /^(?:@field\/)?cascade\/(?:image|io)$/ }, (args) => {
        const source = args.path.endsWith('/io') ? io : image;
        return source ? { path: source } : undefined;
      });
    },
  };
}

function cliImageSources(): (string | undefined)[] {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const shim = (name: string) => [
    path.join(here, 'runtime', `${name}.ts`), // dist/cli/runtime, copied by build-cli
    path.join(here, '..', '..', 'server', 'src', 'runtime', `${name}.ts`), // running from src
  ].find((candidate) => existsSync(candidate));
  return [shim('image'), shim('io')];
}

function savedRegistration(moduleId: string, node: ProjectNode): DefinitionNodeRegistration {
  return {
    kind: 'definition-v1',
    moduleId,
    definition: savedDefinition(node),
    loadExecute: async () => { throw new Error(`Legacy module ${moduleId} cannot run through the deterministic runtime`); },
  };
}

function savedDefinition(node: ProjectNode): NodeDefinition {
  const inputs = portDefinitions(node.inputs, 'input');
  const outputs = portDefinitions(node.outputs, 'output');
  // Only the input names, because outputs have their own namespace now: a prop
  // and an output may share a name and dropping the prop for that would be
  // silent data loss. Inputs and props still share one, so a prop colliding
  // there is the one that has to go.
  const used = new Set(Object.keys(inputs));
  const props = Object.fromEntries(Object.entries(node.props ?? {}).filter(([name]) => !used.has(name)).map(([name, value]) => [name, {
    type: 'any',
    default: jsonValue(value && typeof value === 'object' && 'value' in value ? (value as any).value : value),
  }]));
  return {
    apiVersion: 1,
    runsOn: 'portable',
    inputs,
    outputs,
    props,
  } as NodeDefinition;
}

function validateDynamicDocument(document: any): void {
  if (!Array.isArray(document.nodes)) throw new Error('Graph document must contain a nodes array');
  const ids = new Set<string>();
  for (const node of document.nodes as ProjectNode[]) {
    if (!node || typeof node.id !== 'string' || !node.id || !moduleId(node)) {
      throw new Error('Every graph node must have a non-empty id and module');
    }
    if (ids.has(node.id)) throw new Error(`Duplicate node id: ${node.id}`);
    ids.add(node.id);
  }
  if (document.connections !== undefined && !Array.isArray(document.connections)) {
    throw new Error('Graph connections must be an array');
  }
  for (const [index, connection] of (document.connections ?? []).entries()) {
    const endpoints = Array.isArray(connection)
      ? connection
      : [connection?.source, connection?.target];
    if (endpoints.length !== 2) throw new Error(`Connection ${index} must have two endpoints`);
    for (const endpoint of endpoints) {
      const nodeId = Array.isArray(endpoint) ? endpoint[0] : endpoint?.nodeId;
      if (typeof nodeId !== 'string' || !ids.has(nodeId)) {
        throw new Error(`Connection ${index} references an unknown node`);
      }
    }
  }
}

function portDefinitions(value: unknown, direction: 'input' | 'output'): Record<string, any> {
  if (!Array.isArray(value)) return {};
  return Object.fromEntries(value.flatMap((port: any, index) => {
    const name = typeof port?.name === 'string' && /^[A-Za-z][A-Za-z0-9_]*$/.test(port.name) ? port.name : `${direction}_${index}`;
    if (port?.portType === 'trigger' || port?.dataType === 'trigger') return [[name, { kind: 'trigger' }]];
    const definition: Record<string, unknown> = { kind: 'data', type: cascadeType(port?.dataType) };
    if (direction === 'input' && ('defaultValue' in (port ?? {}) || 'value' in (port ?? {}))) {
      definition.default = jsonValue('defaultValue' in port ? port.defaultValue : port.value);
    }
    return [[name, definition]];
  }));
}

export function moduleId(node: ProjectNode): string {
  return typeof node?.module === 'string' ? node.module : typeof node?.type === 'string' ? node.type : '';
}

function cascadeType(value: unknown): string {
  if (value === 'number') return 'float';
  if (value === 'boolean') return 'bool';
  return typeof value === 'string' && value !== 'trigger' ? value : 'any';
}

function jsonValue(value: unknown): any {
  try { return value === undefined ? null : JSON.parse(JSON.stringify(value)); }
  catch { return null; }
}

function resolver(registrations: DefinitionNodeRegistration[]) {
  const modules = new Map(registrations.map((registration) => [registration.moduleId, registration]));
  return { resolve: async (id: string) => modules.get(id) ?? null };
}

function formatDiagnostic(diagnostic: any): string {
  const location = diagnostic.file ? `${diagnostic.file}${diagnostic.line ? `:${diagnostic.line}:${diagnostic.column}` : ''}: ` : '';
  return `${location}${diagnostic.code}: ${diagnostic.message}`;
}

function within(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

async function exists(file: string): Promise<boolean> {
  try { await fs.access(file); return true; } catch { return false; }
}

/**
 * The static definition of each module id, read exactly as `check` reads it,
 * or `undefined` for a module with none (dynamic, missing, or broken). Used by
 * the graph editor to know a node's ports and parameters before it writes.
 * Each module is read on its own, so one broken module file does not stop an
 * edit to the rest of the graph.
 */
export async function moduleDefinitions(
  file: string,
  ids: readonly string[],
): Promise<Map<string, NodeDefinition | undefined>> {
  const definitions = new Map<string, NodeDefinition | undefined>();
  for (const id of new Set(ids)) {
    const builtin = headlessBuiltin(id);
    if (builtin) {
      definitions.set(id, builtin.definition);
      continue;
    }
    try {
      const prepared = await prepare(file, { nodes: [{ id: 'probe', module: id }] }, false);
      definitions.set(id, prepared.deterministic.has(id) ? prepared.registrations[0]?.definition : undefined);
    } catch {
      definitions.set(id, undefined);
    }
  }
  return definitions;
}

/** Every module id the CLI can resolve without a project: the runtime's built-in nodes. */
export function builtinModuleIds(): string[] {
  return headlessBuiltinRegistrations.map((registration) => registration.moduleId);
}

/**
 * What `validate` and `check` would say about a document, as data instead of
 * console output: the same preparation and the same runtime load and preflight,
 * so an edit is refused for exactly the reasons `cascade check` would give.
 */
export async function diagnoseGraph(
  file: string,
  document: any,
): Promise<{ errors: string[]; warnings: string[] }> {
  const errors: string[] = [];
  const warnings: string[] = [];
  try {
    const resolved = await resolveGraphAliases(file, document, moduleDefinitions);
    document = resolved.document;
    warnings.push(...resolved.warnings);
    const prepared = await prepare(file, document, false);
    for (const item of prepared.unresolved) warnings.push(line(item).trim());
    warnings.push(...prepared.retired);
    const nodes = document.nodes as ProjectNode[];
    if (nodes.some((node) => !prepared.deterministic.has(moduleId(node)))) {
      validateDynamicDocument(document);
      return { errors, warnings };
    }
    let host: RuntimeHost;
    try {
      host = createProjectHost(file, prepared.registrations);
    } catch {
      host = createNodeRuntimeHost({ modules: resolver(prepared.registrations) });
    }
    const runtime = createRuntime({ host, nodes: prepared.registrations });
    try {
      const graph = await runtime.load(document);
      const classified = classifyPreflight(graph.preflight());
      errors.push(...classified.errors.map((item) => line(item).trim()));
      warnings.push(...classified.warnings.map((item) => line(item).trim()));
    } finally {
      await runtime.dispose();
      await disposeProjectGpu(host);
    }
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }
  return { errors, warnings };
}
