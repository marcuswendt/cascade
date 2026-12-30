/**
 * Single-project model — round 32 re-scope, per Marcus's own architecture:
 * Cascade is a generic framework/CLI, not a multi-project manager. A
 * "project" is just any existing git repo with a `.cascade` graph file at
 * its root and a `nodes/<module-name>/index.ts` folder for custom nodes
 * (an existing artwork repo becomes a project exactly as it already sits —
 * no migration, no separate projects database). `cascade .` starts a
 * server scoped to CWD (or an explicit path argument); there is no
 * project list/switch inside the app — switching projects means running
 * `cascade` in a different directory.
 *
 * This replaces the earlier multi-project PROJECTS_DIR model entirely —
 * everything here is scoped to ONE fixed PROJECT_ROOT, set once at
 * startup (see cli.ts), not per-request.
 */
import fs from 'fs/promises';
import fssync from 'fs';
import path from 'path';
import { canonicalPath, isWithin, resolveWithinRoot, PathSafetyError } from './pathSafety.js';
import { readProjectManifest } from './projectConfig.js';
import { nodeModuleDir } from './nodeVersions.js';
import { describeSource, importedSourceOf, projectNodeLayers } from './nodeSources.js';
import { derivativeOfGraph, listDerivatives, projectRootOf, readDerivative, DERIVATIVE_FILE, type Derivative } from './derivatives.js';
import { ShellService } from './shell/service.js';
import { createRequire } from 'node:module';
import type * as TS from 'typescript';
import { extractNodeDefinition } from '@cascade/runtime/definition/extract';
import type { NodeDefinition } from '@cascade/contracts';

export { PathSafetyError };

// OffscreenCanvas and related drawing APIs are portable because the headless
// host installs them. These identifiers require an actual browser page.
const BROWSER_ONLY_IDENTIFIERS = new Set([
  'document',
  'window',
  'navigator',
  'localStorage',
  'sessionStorage',
  'HTMLCanvasElement',
  'HTMLImageElement',
  'HTMLElement',
  'WebGLRenderingContext',
  'WebGL2RenderingContext',
  'requestAnimationFrame',
]);

/** TypeScript, read on first use: a project with no node source to classify never pays its ~100 ms. */
let typescriptModule: typeof TS | undefined;
function typescript(): typeof TS {
  return (typescriptModule ??= createRequire(import.meta.url)('typescript') as typeof TS);
}

function usesBrowserOnlyApi(source: string, fileName: string): boolean {
  const ts = typescript();
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let found = false;
  const visit = (node: TS.Node): void => {
    if (found) return;
    if (ts.isIdentifier(node) && BROWSER_ONLY_IDENTIFIERS.has(node.text)) {
      const parent = node.parent;
      const isPropertyName =
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        (ts.isPropertyDeclaration(parent) && parent.name === node) ||
        (ts.isMethodDeclaration(parent) && parent.name === node);
      if (!isPropertyName) {
        found = true;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

export interface ProjectPanelMeta {
  readonly name: string;
  readonly title: string;
  readonly icon: string | null;
  readonly rendererTypes?: readonly string[];
}

export class ProjectRoot {
  readonly root: string;
  readonly shell: ShellService;
  /** Graph named explicitly on the command line (`cascade artwork.cascade`),
   * relative to the root. Null when `cascade` was pointed at a directory —
   * resolveDefaultGraph() then picks one by convention. */
  readonly explicitGraph: string | null;

  /** The derivative this root serves (server/src/derivatives.ts), whose `nodes/` is searched first. */
  readonly derivative: Derivative | null;

  constructor(root: string, explicitGraph: string | null = null, derivative: Derivative | null = null) {
    this.root = path.resolve(root);
    this.derivative = derivative;
    if (!fssync.existsSync(this.root) || !fssync.statSync(this.root).isDirectory()) {
      throw new Error(`Project root does not exist or is not a directory: ${this.root}`);
    }
    this.explicitGraph = explicitGraph;
    this.shell = new ShellService(this);
  }

  /** The graph the client should open on startup, or null when there is
   * nothing obvious to open. Order: the file named on the command line,
   * then `index.cascade` by convention, then the sole `.cascade` file if
   * there is exactly one. With several files and no `index.cascade` this
   * returns null rather than guessing — the app opens empty and File >
   * Open picks. Copies Studio keeps when a save conflicts
   * (`copyNameOf` in src/editor/projectGraphApi.ts) do not count, or the
   * first conflict would make a one-graph project open empty. */
  async resolveDefaultGraph(): Promise<string | null> {
    if (this.explicitGraph) return this.explicitGraph;
    const all = (await this.listGraphFiles()).filter((g) => !g.includes('/'));
    const originals = all.filter((g) => !/\.copy-\d{8}-\d{6}(-\d+)?\.cascade$/.test(g));
    const graphs = originals.length ? originals : all;
    if (graphs.includes('index.cascade')) return 'index.cascade';
    if (graphs.length === 1) return graphs[0];
    return null;
  }

  /** Split a `cascade <arg>` argument into a root directory and, when the
   * argument named a `.cascade` file, the graph inside it. */
  static fromArg(arg: string): ProjectRoot {
    const resolved = path.resolve(arg);
    // A derivative folder opens on its own graph, in the project above it.
    if (fssync.existsSync(path.join(resolved, DERIVATIVE_FILE)) && !fssync.existsSync(path.join(resolved, 'cascade.json'))) {
      const root = projectRootOf(path.join(resolved, DERIVATIVE_FILE));
      const derivative = readDerivative(root, path.relative(root, resolved));
      return new ProjectRoot(root, derivative.graph, derivative);
    }
    const isFile = fssync.existsSync(resolved) && fssync.statSync(resolved).isFile();
    if (isFile || resolved.endsWith('.cascade')) {
      if (!resolved.endsWith('.cascade')) {
        throw new Error(`Not a .cascade file: ${resolved}`);
      }
      if (!isFile) {
        throw new Error(`Graph file does not exist: ${resolved}`);
      }
      return ProjectRoot.forGraph(resolved);
    }
    return new ProjectRoot(resolved);
  }

  /** The project a graph file belongs to: the nearest cascade.json above it, with the derivative it sits in. */
  static forGraph(graphFile: string): ProjectRoot {
    const file = path.resolve(graphFile);
    const root = projectRootOf(file);
    return new ProjectRoot(root, path.relative(root, file), derivativeOfGraph(root, file));
  }

  private readonly derivativeViews = new Map<string, ProjectRoot>();

  /** Studio's `?derivative=<id>`: this project seen from one derivative (its nodes/ first). No id, this root. */
  forDerivative(id: unknown): ProjectRoot {
    if (typeof id !== 'string' || !id || id === this.derivative?.id) return this;
    let view = this.derivativeViews.get(id);
    if (!view) {
      const found = listDerivatives(this.root).find((item) => item.id === id);
      if (!found) throw new PathSafetyError(`no derivative "${id}" in this project`);
      view = new ProjectRoot(this.root, found.graph, found);
      this.derivativeViews.set(id, view);
    }
    return view;
  }

  /**
   * Node folders searched in order: the derivative's `nodes/` first, then the
   * project's, then each imported source's (cascade.json `nodes.from`, absolute).
   */
  get nodeLayers(): string[] {
    return projectNodeLayers(this.root, this.derivative);
  }

  resolve(relativePath: string = ''): string {
    return resolveWithinRoot(this.root, relativePath);
  }

  /**
   * A node module path as `nodeModuleDir` or `projectModuleFile` gives it:
   * project-relative, or absolute. An absolute one inside an imported node
   * source is confined to that source; anything else to the project. Reads only.
   */
  resolveNodePath(target: string): string {
    if (!path.isAbsolute(target)) return this.resolve(target);
    const source = importedSourceOf(this.root, target);
    if (!source) return this.resolve(path.relative(this.root, target));
    return resolveWithinRoot(source.root, path.relative(source.root, canonicalPath(target)));
  }

  /** Resolve browser-readable project media. `shared/` is the one intentional
   * external root: projects use it for reusable nodes, panels, and cached source
   * assets. Its canonical target remains independently confined, while every
   * other symlink escape is rejected by resolve(). */
  resolveMedia(relativePath: string): string {
    const normalized = relativePath.split('\\').join('/');
    if (normalized === 'shared' || normalized.startsWith('shared/')) {
      return this.resolveShared(...normalized.split('/').slice(1));
    }
    try {
      return this.resolve(relativePath);
    } catch (error) {
      if (!(error instanceof PathSafetyError)) throw error;
      const declared = this.resolveDeclaredRead(relativePath);
      if (declared) return declared;
      throw error;
    }
  }

  /**
   * A read outside the project, allowed only into a root the project declares
   * in cascade.json `"reads"` (`["../other/data"]`). Reached by `..` or by a
   * symlink alike: the canonical target must lie under the canonical read
   * root. Never used for writes — `resolve()` still refuses those.
   */
  private resolveDeclaredRead(relativePath: string): string | null {
    if (path.isAbsolute(relativePath)) return null;
    const reads = readProjectManifest(this.root).reads;
    if (!reads.length) return null;
    const target = canonicalPath(path.resolve(this.root, relativePath));
    for (const folder of reads) {
      let base: string;
      try { base = fssync.realpathSync(path.resolve(this.root, folder)); } catch { continue; }
      if (isWithin(base, target)) return target;
    }
    return null;
  }

  /**
   * Where a node may write a file under its own name: `.cascade-cache/`, or a
   * folder the project declares in cascade.json `"writes"` (`["renders"]`).
   * Returns the folder the normalised path falls in, or null. Containment is
   * still `resolve()`'s, so a symlink out of a write folder is refused.
   */
  writeFolderOf(relativePath: string): string | null {
    const clean = path.posix.normalize(relativePath.split('\\').join('/').replace(/^\.?\//, ''));
    for (const folder of ['.cascade-cache', ...readProjectManifest(this.root).writes])
      if (clean.startsWith(`${folder}/`)) return folder;
    return null;
  }

  /**
   * Whether this project is under version control, walking **up** rather than
   * looking only at the root.
   *
   * It checked `<root>/.git` alone, which is right for a sketch that is its own
   * repository and wrong for one inside a repository of sketches — every
   * example in `cascade-sketches` reported *"not a git repo yet"* while sitting
   * in a perfectly good repo. Found 2026-09-09 by an agent that mentioned it in
   * passing while launching a server, which is the sort of aside worth reading.
   *
   * A worktree's `.git` is a file rather than a directory, so the test is
   * existence and not `isDirectory()`. And the walk stops at the filesystem
   * root, where `dirname` stops changing — a `while (true)` on `dirname` is an
   * infinite loop on any path that never contains one.
   */
  get isGitRepo(): boolean {
    let directory = this.root;
    for (;;) {
      if (fssync.existsSync(path.join(directory, '.git'))) return true;
      const parent = path.dirname(directory);
      if (parent === directory) return false;
      directory = parent;
    }
  }

  /** Sorted graph paths (forward slashes, relative to the root): those directly
   * in the project root, then those in subfolders, so
   * `?graph=derivatives/x/graphs/y.cascade` opens. The walk skips dot-folders
   * and `node_modules`, does not follow symlinks, and stops at depth 6. The
   * caller chooses the active document when a project contains several. */
  async listGraphFiles(): Promise<string[]> {
    const found: string[] = [];
    const walk = async (relative: string, depth: number): Promise<void> => {
      const entries = await fs.readdir(relative ? this.resolve(relative) : this.root, { withFileTypes: true });
      for (const e of entries) {
        const name = relative ? `${relative}/${e.name}` : e.name;
        if (e.isFile() && e.name.endsWith('.cascade')) found.push(name);
        else if (e.isDirectory() && depth < 6 && !e.name.startsWith('.') && e.name !== 'node_modules') {
          await walk(name, depth + 1).catch(() => {});
        }
      }
    };
    await walk('', 0);
    const depthOf = (f: string) => f.split('/').length;
    return found.sort((a, b) => depthOf(a) - depthOf(b) || (a < b ? -1 : a > b ? 1 : 0));
  }

  async readGraph(filename: string): Promise<string> {
    const full = this.resolve(filename);
    if (!filename.endsWith('.cascade')) {
      throw new PathSafetyError(`not a .cascade file: ${filename}`);
    }
    return fs.readFile(full, 'utf-8');
  }

  /** Save over revision `base` (null: a new file); throws GraphConflictError otherwise. */
  async writeGraph(filename: string, content: string, base: string | null): Promise<{ revision: string }> {
    const full = this.resolve(filename);
    if (!filename.endsWith('.cascade')) {
      throw new PathSafetyError(`not a .cascade file: ${filename}`);
    }
    // Through a symlink to its target (resolve() has already confined the target to the root).
    const { saveGraphFile } = await import('./graphSave.js'); // on use: a run only reads graphs
    return saveGraphFile(full, content, { base });
  }

  /** `nodes/<moduleName>/` folders — one per custom node type. */
  async listNodeModules(): Promise<string[]> {
    const names = new Set<string>();
    for (const layer of this.nodeLayers) {
      const nodesDir = path.isAbsolute(layer) ? layer : this.resolve(layer);
      if (!fssync.existsSync(nodesDir)) continue;
      for (const e of await fs.readdir(nodesDir, { withFileTypes: true }))
        if (e.isDirectory() && !e.name.startsWith('.')) names.add(e.name);
    }
    return [...names].sort();
  }

  /** Project-owned browser panels. A project-local panel overrides a panel
   * with the same name provided by `shared/panels`. */
  async listPanels(): Promise<string[]> {
    const [local, shared] = await Promise.all([
      this.listPanelDirectory(this.resolve('panels')),
      this.listPanelDirectory(this.resolveShared('panels')),
    ]);
    return [...new Set([...local, ...shared])].sort();
  }

  /** Statically declared panel metadata. Reading this never imports or
   * executes project code. */
  async panelMeta(name: string): Promise<ProjectPanelMeta> {
    const source = await this.readPanelModuleFile(name);
    const rendererTypes = exportedStringArray(source, 'rendererTypes');
    return {
      name,
      title: exportedString(source, 'title') ?? name,
      icon: exportedString(source, 'icon'),
      ...(rendererTypes === null ? {} : { rendererTypes }),
    };
  }

  /** Resolve the selected panel entry, preferring the project-local version.
   * Kept public for the compiler; callers must not use it for arbitrary files. */
  async resolvePanelEntry(name: string): Promise<string> {
    this.assertExtensionName(name, 'panel');
    const entries = [
      this.resolve(path.join('panels', name, 'index.ts')),
      this.resolveShared('panels', name, 'index.ts'),
    ];
    for (const entry of entries) {
      try {
        const stat = await fs.stat(entry);
        if (stat.isFile()) return entry;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
    }
    // Preserve normal filesystem ENOENT semantics for route error handling.
    await fs.access(entries[0]);
    return entries[0];
  }

  /**
   * Where a node module's work actually happens.
   *
   * A declaration normally wins. `cascade/shell` is the exception: it is a
   * server-only effect, so declaring that import as browser code is rejected
   * before compilation or loading. Otherwise the environment is inferred,
   * distinction is already legible in the code — a node whose work happens
   * server-side is exactly one that calls the exec bridge, since a module
   * compiled into the browser cannot spawn a subprocess itself. That fallback
   * is what makes every existing Python-backed node report correctly without
   * being edited.
   *
   * Both kinds are peers: they exchange images as project-relative paths, which
   * the browser reads back through /api/media.
   * Undeclared legacy modules infer a host only from explicit host APIs;
   * otherwise they remain portable. A literal runsOn declaration always wins.
   */
  async moduleRunsOn(moduleName: string): Promise<'portable' | 'server' | 'browser'> {
    let source: string;
    try {
      source = await this.readNodeModuleFile(moduleName);
    } catch {
      return 'browser';
    }
    // A definition-v1 node states its environment inside the `definition`
    // literal, where `export const runsOn` never appears. Reading only the
    // legacy form classified every such node as 'browser' — so the deliberate,
    // preferred node style was the one the server got wrong.
    const fromDefinition = this.definitionOf(moduleName, source);
    if (fromDefinition?.runsOn) return fromDefinition.runsOn;

    const declared = source.match(/export\s+const\s+runsOn\s*[:=][^'"`]*['"`](portable|server|browser)['"`]/);
    const importsShell = /(?:from\s+|import\s*(?:\(\s*)?|require\s*\(\s*)['"`]cascade\/shell['"`]/.test(source);
    if (importsShell && declared && declared[1] !== 'server') {
      throw new Error(`Node module "${moduleName}" imports cascade/shell but declares runsOn = '${declared?.[1]}'; shell nodes must run on the server`);
    }
    if (declared) return declared[1] as 'portable' | 'server' | 'browser';
    // `runStage<{ path: string }>(...)` is the idiomatic call and the old
    // pattern could not see past the type argument, so a Python-backed node
    // written the normal way fell through to 'browser'.
    if (/\/api\/exec|runStage\s*(?:<[^>]*>)?\s*\(/.test(source) || importsShell) return 'server';
    return usesBrowserOnlyApi(source, `nodes/${moduleName}/index.ts`) ? 'browser' : 'portable';
  }

  /**
   * A node module's declared icon, if it names one (`export const icon = 'Cloud'`),
   * and the shape its definition declares.
   *
   * A project's nodes all fell back to the same cog, because the icon table is a
   * hardcoded list of Cascade's own built-ins and knows nothing about a project.
   * Letting a module say what it is turns a wall of identical boxes into
   * something you can read at a glance.
   */
  async moduleLook(moduleName: string): Promise<{ icon: string | null; shape: string | null }> {
    try {
      const source = await this.readNodeModuleFile(moduleName);
      const definition = this.definitionOf(moduleName, source);
      // Same two spellings as runsOn: inside the definition, or the legacy export.
      const icon = definition?.icon ??
        source.match(/export\s+const\s+icon\s*[:=][^'"`]*['"`]([A-Za-z0-9]+)['"`]/)?.[1] ??
        null;
      return { icon, shape: definition?.shape ?? null };
    } catch {
      return { icon: null, shape: null };
    }
  }

  /**
   * A node module's definition-v1 `definition`, read statically.
   *
   * Static on purpose: classification happens before compilation, so the module
   * cannot be imported to be asked. `extractNodeDefinition` walks the AST, which
   * is the same thing `cascade check` does, so Studio and the CLI agree.
   * Returns null for a legacy dynamic module, which has no definition to find.
   */
  private definitionOf(moduleName: string, source: string): NodeDefinition | null {
    try {
      const result = extractNodeDefinition(source, `nodes/${moduleName}/index.ts`, typescript());
      return result.ok ? result.definition : null;
    } catch {
      return null;
    }
  }

  private async readPanelModuleFile(name: string): Promise<string> {
    return fs.readFile(await this.resolvePanelEntry(name), 'utf-8');
  }

  private async listPanelDirectory(directory: string): Promise<string[]> {
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }

    const panels = await Promise.all(entries
      .filter((entry) => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink()))
      .map(async (entry) => {
        try {
          return (await fs.stat(path.join(directory, entry.name, 'index.ts'))).isFile() ? entry.name : null;
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
          throw err;
        }
      }));
    return panels.filter((name): name is string => name !== null);
  }

  /** `shared/` may intentionally link to a sibling library. Its canonical
   * target is a second confined root for shared project extensions only. */
  private resolveShared(...segments: string[]): string {
    const sharedLink = path.join(this.root, 'shared');
    let sharedRoot = sharedLink;
    try {
      sharedRoot = fssync.realpathSync(sharedLink);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return path.join(sharedLink, ...segments);
      throw error;
    }
    return resolveWithinRoot(sharedRoot, ...segments);
  }

  private assertExtensionName(name: string, kind: string): void {
    if (!name || name === '.' || name === '..' || name.startsWith('.') || name !== path.basename(name)) {
      throw new PathSafetyError(`invalid ${kind} name: ${name}`);
    }
  }

  /** The folder a module name resolves to: `pulse-volume@2` may be `nodes/pulse-volume` (server/src/nodeVersions.ts). */
  nodeModuleDir(moduleName: string): string {
    this.resolve(path.join('nodes', moduleName));
    return nodeModuleDir(this.root, moduleName, (file) => {
      try {
        const version = this.definitionOf(moduleName, fssync.readFileSync(file, 'utf-8'))?.version;
        return typeof version === 'number' ? version : undefined;
      } catch { return undefined; }
    }, this.nodeLayers);
  }

  async readNodeModuleFile(moduleName: string, relativeFile: string = 'index.ts'): Promise<string> {
    const full = this.resolveNodePath(path.join(this.nodeModuleDir(moduleName), relativeFile));
    return fs.readFile(full, 'utf-8');
  }

  /**
   * Where a write to `moduleName` lands: the folder a read resolves to when the module
   * exists (so an edit saves the file that was opened), else the first node layer, which
   * for a derivative is its own `nodes/`. A new module never lands in the parent's.
   * A module imported from a node source (cascade.json `nodes.from`) is never written.
   */
  writableNodeModuleDir(moduleName: string): string {
    const resolved = this.nodeModuleDir(moduleName);
    if (path.isAbsolute(resolved)) {
      const source = importedSourceOf(this.root, resolved);
      throw new PathSafetyError(`project.${moduleName} is imported read-only from ${source ? describeSource(this.root, source) : resolved}; `
        + `edit it there, or copy it into nodes/${moduleName}/ to override it in this project`);
    }
    if (fssync.existsSync(path.join(this.root, resolved, 'index.ts'))) return resolved;
    return path.join(this.nodeLayers[0], moduleName);
  }

  /** Writes through `writableNodeModuleDir`; returns the project-relative folder written to. */
  async writeNodeModuleFile(moduleName: string, relativeFile: string, content: string): Promise<string> {
    const folder = this.writableNodeModuleDir(moduleName);
    const full = this.resolve(path.join(folder, relativeFile));
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content, 'utf-8');
    return folder;
  }

  /** Creates `<layer>/<moduleName>/index.ts` unless the module exists; returns its project-relative folder. */
  async ensureNodeModuleScaffold(moduleName: string): Promise<string> {
    const folder = this.writableNodeModuleDir(moduleName);
    const dir = this.resolve(folder);
    await fs.mkdir(dir, { recursive: true });
    const indexPath = path.join(dir, 'index.ts');
    if (!fssync.existsSync(indexPath)) {
      await fs.writeFile(
        indexPath,
        `// ${moduleName} — scaffolded by Cascade. Replace with real node logic.\n` +
          `// Every node module exports execute(node, graph); real imports work here —\n` +
          `// relative files in this project, npm deps, whatever the code needs.\n\n` +
          `export function execute(node, graph) {\n  // node.in('name', defaultValue) / node.out('name').setValue(value)\n}\n`,
        'utf-8'
      );
    }
    return folder;
  }
}

/** Extract a literal `export const` string without evaluating the module. */
function exportedString(source: string, exportName: string): string | null {
  const match = source.match(new RegExp(
    `export\\s+const\\s+${exportName}\\s*(?::[^=]+)?=\\s*([\\'\"\x60])((?:\\\\.|(?!\\1)[^\\\\])*)\\1`
  ));
  if (!match || (match[1] === '`' && match[2].includes('${'))) return null;
  if (match[1] === '"') {
    try {
      return JSON.parse(`"${match[2]}"`) as string;
    } catch {
      return null;
    }
  }
  return match[2].replace(/\\([\\'"`])/g, '$1');
}

/** Extract a literal exported string array. Any non-literal member makes the
 * declaration undiscoverable rather than causing project code to execute. */
function exportedStringArray(source: string, exportName: string): string[] | null {
  const declaration = new RegExp(`export\\s+const\\s+${exportName}\\s*(?::[^=]+)?=\\s*\\[`).exec(source);
  if (!declaration) return null;

  const values: string[] = [];
  const start = declaration.index + declaration[0].length;
  const end = source.indexOf(']', start);
  if (end < 0) return null;
  const contents = source.slice(start, end);
  const literal = /(['"`])([^'"`]*)\1/g;
  let cursor = 0;
  for (const match of contents.matchAll(literal)) {
    if (!/^[\s,]*$/.test(contents.slice(cursor, match.index))) return null;
    if (match[1] === '`' && match[2].includes('${')) return null;
    const decoded = exportedString(`export const value = ${match[0]}`, 'value');
    if (decoded === null) return null;
    values.push(decoded);
    cursor = (match.index ?? 0) + match[0].length;
  }
  return /^[\s,]*$/.test(contents.slice(cursor)) ? values : null;
}
