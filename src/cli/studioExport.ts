/**
 * `cascade export --studio`: Studio itself, frozen to Editor mode (plan v3, step 2).
 *
 * The same boundary as the editor export (prepareExport: the published subgraph,
 * no live sources, the leak scan), but the page is the Studio build rather than
 * the player shell. Its server calls are answered from `frozen-studio.json`
 * (src/editor/frozenStudio.ts): the graph, the node listing, every project
 * module pre-bundled by the server's own compile pass, and the project name.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileProjectModule, compileProjectPanel } from '../../server/src/compile.js';
import type { ProjectRoot } from '../../server/src/project.js';
import { editorProjectPanel } from '../editor/editorPanelName.js';
import { prepareExport, scanForLeaks, type ExportPlan } from './editorExport.js';
import { exists } from './webBuild.js';
import { studioOrigin, type EditorPanelDeclaration } from '../../packages/contracts/src/index.js';

/** What src/editor/frozenStudio.ts answers Studio's server calls from. */
export interface FrozenStudioManifest {
  readonly format: 'cascade.frozen-studio';
  readonly version: 1;
  readonly graph: { readonly file: string; readonly document: unknown };
  /** What `GET /api/nodes` answers. */
  readonly nodes: { readonly modules: readonly string[]; readonly runsOn: Record<string, string>; readonly icons: Record<string, string> };
  /** Module folder name -> the browser ESM the server's compile pass produced for it. */
  readonly compiled: Record<string, string>;
  /** Embedded source -> its compiled ESM. */
  readonly embedded: Record<string, string>;
  /** The graph's own panel (`editor.panel`): what `GET /api/panels` lists for it, and its compiled ESM. */
  readonly panel?: { readonly meta: Awaited<ReturnType<ProjectRoot['panelMeta']>>; readonly code: string };
  readonly project: { readonly name: string };
  /** The Studio "Open Studio" hands the session to (`--studio-url`, else `editor.studio.url`). Absent: no link. */
  readonly studioUrl?: string;
}

const FROZEN_MANIFEST = 'frozen-studio.json';
const STUDIO_BUILD = fileURLToPath(new URL('../../dist/', import.meta.url));

/** The declared panel compiled as Studio's server compiles it, or why Studio has none to show. */
async function declaredStudioPanel(project: ProjectRoot, declared: EditorPanelDeclaration | undefined): Promise<FrozenStudioManifest['panel'] | { warning: string } | undefined> {
  if (!declared) return undefined;
  const name = editorProjectPanel(declared);
  const found = name !== undefined && await project.resolvePanelEntry(name).then(() => true, () => false);
  if (!found) return { warning: `editor.panel ${declared.module} is not in this export: Studio shows only panels/<name>/index.ts` };
  const result = await compileProjectPanel(project, name);
  if (!result.ok) throw new Error(`Panel ${name} did not compile:\n${result.errors.join('\n')}`);
  return { meta: await project.panelMeta(name), code: result.code };
}

/** Build the frozen Studio site into `outOption` from the Studio build in `studio` (index.html, assets/). */
export async function exportStudio(file: string, outOption: string, studio = STUDIO_BUILD, options: { studioUrl?: string } = {}): Promise<{ plan: ExportPlan; directory: string; manifest: FrozenStudioManifest }> {
  const { plan: prepared, project, document, modules, declaredPanel } = await prepareExport(file);
  const requested = options.studioUrl ?? document.editor?.studio?.url;
  const studioUrl = requested === undefined ? undefined : studioOrigin(requested) ?? undefined;
  if (requested !== undefined && !studioUrl) throw new Error(`Studio URL ${requested} must be a bare http(s) origin, like https://studio.example.ts.net:8444`);
  const out = path.resolve(outOption);
  if (await exists(out) && !(await exists(path.join(out, FROZEN_MANIFEST))))
    throw new Error(`${out} exists and is not a previous Studio export. Choose a new directory.`);
  const html = await fs.readFile(path.join(studio, 'index.html'), 'utf8').catch(() => {
    throw new Error(`No Studio build in ${studio}: run \`npm run build\` first`);
  });
  const nodes = { modules: [] as string[], runsOn: {} as Record<string, string>, icons: {} as Record<string, string> };
  const compiled: Record<string, string> = {};
  for (const { id } of modules) {
    const name = id.replace(/^project\./, '');
    const result = await compileProjectModule(project, name);
    if (!result.ok) throw new Error(`${id} did not compile:\n${result.errors.join('\n')}`);
    compiled[name] = result.code;
    nodes.modules.push(name);
    nodes.runsOn[name] = await project.moduleRunsOn(name);
    const icon = await project.moduleIcon(name);
    if (icon) nodes.icons[name] = icon;
  }
  const panel = await declaredStudioPanel(project, declaredPanel);
  const plan: ExportPlan = panel && 'warning' in panel ? { ...prepared, warnings: [...prepared.warnings, panel.warning] } : prepared;
  const shipped = panel && 'code' in panel ? panel : undefined;
  const editor = shipped ? { ...document.editor, panel: { ...declaredPanel, module: `panels/${shipped.meta.name}/index.ts` } } : document.editor;
  const manifest: FrozenStudioManifest = {
    format: 'cascade.frozen-studio', version: 1,
    ...(shipped ? { panel: shipped } : {}),
    // The shipped document drops `source`, and Studio's Graph.fromJSON loads a module as project code only when it is there.
    graph: { file: plan.graph, document: { ...document, editor, nodes: document.nodes.map((node) => (node.module && Object.prototype.hasOwnProperty.call(compiled, node.module.replace(/^project\./, '')) ? { ...node, source: 'project' } : node)) } },
    nodes, compiled, embedded: {},
    project: { name: path.basename(project.root) },
    ...(studioUrl ? { studioUrl } : {}),
  };
  await fs.mkdir(path.dirname(out), { recursive: true });
  const staging = await fs.mkdtemp(path.join(path.dirname(out), '.cascade-studio-export-'));
  try {
    await fs.writeFile(path.join(staging, 'index.html'), html.replace('<head>', `<head>\n  <meta name="cascade-frozen" content="./${FROZEN_MANIFEST}">`));
    await fs.writeFile(path.join(staging, FROZEN_MANIFEST), JSON.stringify(manifest));
    await fs.writeFile(path.join(staging, 'export-manifest.json'), `${JSON.stringify(plan, null, 2)}\n`);
    // Scanned before the Studio build goes in: that is Cascade's own code, the same for every export, and it
    // names file:// and .env itself. What comes from the project is the graph, the modules and the page.
    await scanForLeaks(staging, project.root);
    // The precompressed copies are for Studio's own server; a static host compresses for itself.
    await fs.cp(path.join(studio, 'assets'), path.join(staging, 'assets'), { recursive: true, filter: (source) => !/\.(br|gz)$/.test(source) });
    await fs.rm(out, { recursive: true, force: true });
    await fs.rename(staging, out);
    await fs.chmod(out, 0o755);
  } catch (error) {
    await fs.rm(staging, { recursive: true, force: true });
    throw error;
  }
  return { plan, directory: out, manifest };
}
