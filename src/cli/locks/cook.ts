/**
 * Cook one node of a graph headlessly and return its outputs.
 *
 * The same host `cascade run` installs (project module compiler, the Python
 * stage bridge with its cache keys, project file io, the headless canvas), set
 * up around one cook and taken down after it, so a lock and a replay render the
 * way a headless run does. The graph is passed as a document rather than read
 * from its file, because a replay cooks the graph the lock stored, not whatever
 * the file says today.
 *
 * Every cook leaves a normal run trace (`.cascade/runs/`) in the project named
 * by `traceRoot`: a replay cooks in a throwaway copy, and its trace has to
 * outlive the copy to be opened afterwards.
 */
import path from 'node:path';
import { setEmbeddedCompiler, setProjectModuleCompiler } from '../../engine/nodeModuleLoader.js';
import { compileEmbedded, compileProjectModule } from '../../../server/src/compile.js';
import { ProjectRoot } from '../../../server/src/project.js';
import { cascadeVersion } from '../../../server/src/stageCache.js';
import { graphSeed } from '../../../packages/runtime/src/seed.js';
import { installProjectIo } from '../headlessIo.js';
import { installHeadlessCanvas } from '../headlessCanvas.js';
import { installProjectStages } from '../projectStages.js';
import { cookProjectGraph, openProjectGraph, type OpenProjectGraph } from '../projectRuntime.js';
import { RunTrace } from '../runTrace.js';

export interface CookResult {
  readonly outputs: ReadonlyMap<string, unknown>;
  /** Every node's outputs, when the cook had no single node to target (`nodeId` empty): what `cascade look` reads. */
  readonly all?: ReadonlyMap<string, ReadonlyMap<string, unknown>>;
  readonly durationMs: number;
  /** The run trace, relative to `traceRoot`, when it could be written. */
  readonly trace?: string;
}

/** The document with `node.prop` values written into it. */
function applyProps(document: any, set: Record<string, unknown>): any {
  const copy = structuredClone(document);
  for (const [key, value] of Object.entries(set)) {
    const dot = key.lastIndexOf('.');
    const node = copy.nodes.find((candidate: { id?: string }) => candidate.id === key.slice(0, dot));
    node.props = { ...(node.props ?? {}), [key.slice(dot + 1)]: value };
  }
  return copy;
}

interface CookOptions { verbose?: boolean; traceRoot?: string; traceGraph?: string; frame?: number }

/** The host a headless cook needs, set up once and taken down by `close`. */
function installCookHost(graphFile: string, document: any, options: CookOptions) {
  const project = ProjectRoot.forGraph(graphFile);
  const trace = new RunTrace(options.traceGraph ?? path.resolve(graphFile), cascadeVersion(), graphSeed(document));
  setProjectModuleCompiler(async (folder) => (await compileProjectModule(project, folder)).code);
  setEmbeddedCompiler(async (code) => (await compileEmbedded(project, code)).code);
  const removeStages = installProjectStages(project, { verbose: options.verbose, onTrace: (stage) => trace.recordStage(stage) });
  const removeIo = installProjectIo(project);
  // Optional, like in `cascade run`: a graph with no canvas node still cooks
  // on a machine without the renderer.
  const canvasPromise = installHeadlessCanvas().catch(() => undefined);
  return {
    project,
    trace,
    async close() {
      removeStages();
      removeIo();
      (await canvasPromise)?.dispose();
      setProjectModuleCompiler(null);
      setEmbeddedCompiler(null);
    },
    ready: canvasPromise.then(() => undefined),
  };
}

function writeRunTrace(host: { project: ProjectRoot; trace: RunTrace }, options: CookOptions): string | undefined {
  try { return host.trace.write(options.traceRoot ?? host.project.root); }
  catch (error) { console.warn(`Could not write the run trace: ${error instanceof Error ? error.message : error}`); return undefined; }
}

function finish(
  host: { project: ProjectRoot; trace: RunTrace },
  outputs: Map<string, ReadonlyMap<string, unknown>>,
  nodeId: string,
  started: number,
  options: CookOptions,
  writeTrace = true,
): CookResult {
  const node = nodeId ? outputs.get(nodeId) : new Map<string, unknown>();
  if (!node) throw new Error(`No node "${nodeId}" in the graph`);
  const written = writeTrace ? writeRunTrace(host, options) : undefined;
  return { outputs: node, ...(nodeId ? {} : { all: outputs }), durationMs: Math.round(performance.now() - started), ...(written ? { trace: written } : {}) };
}

export async function cookNode(
  graphFile: string,
  document: any,
  nodeId: string,
  options: CookOptions = {},
): Promise<CookResult> {
  const host = installCookHost(graphFile, document, options);
  await host.ready;
  const started = performance.now();
  try {
    const { outputs } = await cookProjectGraph(graphFile, document, nodeId || undefined, (graph) => host.trace.attach(graph), options.frame === undefined ? undefined : { frame: options.frame });
    return finish(host, outputs, nodeId, started, options);
  } finally {
    await host.close();
  }
}

/**
 * Cook one node of a graph under many prop settings (a sweep) in one runtime:
 * the first cell cooks the whole upstream cone, later cells cook only what the
 * changed props reach (`run({ reuse: true })`, resident pixels). A prop the
 * loaded graph cannot take live (a structural one) reloads the graph for that cell.
 */
export async function cookCells(
  graphFile: string,
  document: any,
  nodeId: string,
  options: CookOptions = {},
): Promise<{ cook(set: Record<string, unknown>, target?: string): Promise<CookResult>; failedNode(): string | undefined; close(): Promise<void> }> {
  const host = installCookHost(graphFile, document, options);
  await host.ready;
  let open: OpenProjectGraph | undefined;
  let cooked = false;
  const opened = async (set: Record<string, unknown>) => {
    await open?.dispose();
    open = undefined;
    open = await openProjectGraph(graphFile, applyProps(document, set), (graph) => host.trace.attach(graph));
    return open;
  };
  return {
    /** `target`: cook this node instead of `nodeId`, in the same runtime. */
    async cook(set, target = nodeId) {
      const started = performance.now();
      let graph = open;
      if (!graph || !(await graph.setProps(set))) graph = await opened(set);
      const { outputs } = await graph.cook(target || undefined, { reuse: true, ...(options.frame === undefined ? {} : { frame: options.frame }) });
      cooked = true;
      return finish(host, outputs, target, started, options, false);
    },
    failedNode: () => host.trace.unfinished(),
    async close() {
      try {
        await open?.dispose();
        if (cooked) writeRunTrace(host, options);
      } finally { await host.close(); }
    },
  };
}
