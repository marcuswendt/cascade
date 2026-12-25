/**
 * `cascade export --studio`: Studio itself with no server (plan v3, step 2), opening on
 * Editor mode, or on what `--mode` names; `?mode=gallery|editor|studio` overrides it.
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
import type { DerivativeStamp } from '../../server/src/derivatives.js';
import { resolveVendorDir, WASM_VIPS_BROWSER_FILES } from '../../server/src/vendorAssets.js';
import { prepareExport, replaceExport, scanForLeaks, type ExportPlan } from './editorExport.js';
import { exists } from './webBuild.js';
import { editorProjectPanel, studioOrigin, type EditorPanelDeclaration } from '../../packages/contracts/src/index.js';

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
  /**
   * The brand derivative active when it was exported (the graph sits in its folder), as `GET /api/derivatives`
   * lists it: `graph` is the shipped graph, and no `parentGraph`, which is not in the export. Absent: none.
   */
  readonly derivative?: Omit<DerivativeStamp, 'parentGraph'> & { readonly graph: string };
  /** The Studio "Open Studio" hands the session to (`--studio-url`, else `editor.studio.url`). Absent: no link. */
  readonly studioUrl?: string;
  /** The mode the page opens on without `?mode=` (`--mode`). Absent: Editor. */
  readonly mode?: 'gallery' | 'editor' | 'studio';
  /** Preset id -> its picture, relative to the page (`gallery/<id>.jpg`), baked when the export opens on the Gallery. */
  readonly thumbnails?: Record<string, string>;
}

export type StudioExportMode = NonNullable<FrozenStudioManifest['mode']>;
export const STUDIO_EXPORT_MODES: readonly StudioExportMode[] = ['gallery', 'editor', 'studio'];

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

/** `--base volumes` or `/volumes` -> `/volumes/`: a plain path on the host, no query, no `..`, no scheme. */
export function normalizeBase(value: string): string {
  const trimmed = value.trim().replace(/^\/+|\/+$/g, '');
  const base = trimmed === '' ? '/' : `/${trimmed}/`;
  if (/[\s?#\\:]|\/\.\.?\/|\/\//.test(base)) throw new Error(`--base ${value} must be a plain path on the host, like /volumes/`);
  return base;
}

/** How the Studio build writes a root-absolute asset address: in markup, in strings and in CSS. */
const ASSET_REF = /(["'`(])\/assets\//g;
/** Vite's preload helper turns a dependency like `assets/x.js` into `/assets/x.js` with this one function. */
const PRELOAD_ROOT = /function\((\w+)\)\{return`\/`\+\1\}/g;

/** One built file with its root-absolute `/assets/` addresses moved under `base`. Throws when one is left. */
function rebase(text: string, base: string | undefined, name: string): string {
  if (!base || base === '/') return text;
  let helper = false;
  const next = text
    .replace(ASSET_REF, (_, quote: string) => `${quote}${base}assets/`)
    .replace(PRELOAD_ROOT, (_, arg: string) => { helper = true; return `function(${arg}){return\`${base}\`+${arg}}`; });
  // The helper is the file that resolves preload addresses; if it is there and its root form was not found, the build changed.
  if (!helper && /import\.meta\.resolve\?import\.meta\.resolve\(/.test(next)) throw new Error(`--base: the preload helper in ${name} has a shape this export does not know`);
  if (/["'`(]\/assets\//.test(next)) throw new Error(`--base: ${name} still holds a root-absolute /assets/ address`);
  return next;
}

async function rebaseAssets(directory: string, base: string): Promise<void> {
  for (const entry of await fs.readdir(directory, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !/\.(js|css)$/.test(entry.name)) continue;
    const file = path.join(entry.parentPath, entry.name);
    const text = await fs.readFile(file, 'utf8');
    const next = rebase(text, base, entry.name);
    if (next !== text) await fs.writeFile(file, next);
  }
}

/** Build the frozen Studio site into `outOption` from the Studio build in `studio` (index.html, assets/). `base` serves it under a subpath. */
export async function exportStudio(file: string, outOption: string, studio = STUDIO_BUILD, options: { studioUrl?: string; base?: string; mode?: StudioExportMode } = {}): Promise<{ plan: ExportPlan; directory: string; manifest: FrozenStudioManifest }> {
  const { plan: prepared, project, document, modules, declaredPanel } = await prepareExport(file);
  const requested = options.studioUrl ?? document.editor?.studio?.url;
  const studioUrl = requested === undefined ? undefined : studioOrigin(requested) ?? undefined;
  if (requested !== undefined && !studioUrl) throw new Error(`Studio URL ${requested} must be a bare http(s) origin, like https://studio.example.ts.net:8444`);
  const base = options.base === undefined ? undefined : normalizeBase(options.base);
  const out = path.resolve(outOption);
  if (await exists(out) && !(await exists(path.join(out, FROZEN_MANIFEST))))
    throw new Error(`${out} exists and is not a previous Studio export. Choose a new directory.`);
  const html = await fs.readFile(path.join(studio, 'index.html'), 'utf8').catch(() => {
    throw new Error(`No Studio build in ${studio}: run \`npm run build\` first`);
  });
  const nodes = { modules: [] as string[], runsOn: {} as Record<string, string>, icons: {} as Record<string, string>, shapes: {} as Record<string, string> };
  const compiled: Record<string, string> = {};
  for (const { id } of modules) {
    const name = id.replace(/^project\./, '');
    const result = await compileProjectModule(project, name);
    if (!result.ok) throw new Error(`${id} did not compile:\n${result.errors.join('\n')}`);
    compiled[name] = result.code;
    nodes.modules.push(name);
    nodes.runsOn[name] = await project.moduleRunsOn(name);
    const { icon, shape } = await project.moduleLook(name);
    if (icon) nodes.icons[name] = icon;
    if (shape) nodes.shapes[name] = shape;
  }
  const panel = await declaredStudioPanel(project, declaredPanel);
  let plan: ExportPlan = panel && 'warning' in panel ? { ...prepared, warnings: [...prepared.warnings, panel.warning] } : prepared;
  const shipped = panel && 'code' in panel ? panel : undefined;
  const editor = shipped ? { ...document.editor, panel: { ...declaredPanel, module: `panels/${shipped.meta.name}/index.ts` } } : document.editor;
  const manifest: FrozenStudioManifest = {
    format: 'cascade.frozen-studio', version: 1,
    ...(shipped ? { panel: shipped } : {}),
    // The shipped document drops `source`, and Studio's Graph.fromJSON loads a module as project code only when it is there.
    graph: { file: plan.graph, document: { ...document, editor, nodes: document.nodes.map((node) => (node.module && Object.prototype.hasOwnProperty.call(compiled, node.module.replace(/^project\./, '')) ? { ...node, source: 'project' } : node)) } },
    nodes, compiled, embedded: {},
    project: { name: path.basename(project.root) },
    ...(plan.derivative ? { derivative: { id: plan.derivative.id, name: plan.derivative.name, studioMode: plan.derivative.studioMode, parent: plan.derivative.parent, graph: plan.graph } } : {}),
    ...(studioUrl ? { studioUrl } : {}),
    ...(options.mode ? { mode: options.mode } : {}),
  };
  await fs.mkdir(path.dirname(out), { recursive: true });
  const staging = await fs.mkdtemp(path.join(path.dirname(out), '.cascade-studio-export-'));
  try {
    await fs.writeFile(path.join(staging, 'index.html'), rebase(html.replace('<head>', `<head>\n  <meta name="cascade-frozen" content="./${FROZEN_MANIFEST}">`), base, 'index.html'));
    if (options.mode === 'gallery') {
      const baked = await (await import('./galleryThumbnails.js')).bakeGalleryThumbnails(file, staging);
      Object.assign(manifest, { thumbnails: baked.thumbnails });
      plan = { ...plan, warnings: [...plan.warnings, ...baked.warnings] };
    }
    await fs.writeFile(path.join(staging, FROZEN_MANIFEST), JSON.stringify(manifest));
    // wasm-vips is an optional peer the Studio server serves from node_modules (vendorAssets.ts): copy what the
    // browser loads to the same /vendor/wasm-vips/ path, or say the export cooks on the JS kernels.
    const vips = resolveVendorDir('wasm-vips', { projectRoot: project.root, installRoot: path.resolve(studio, '..') });
    if (!vips) {
      plan = { ...plan, warnings: [...plan.warnings, 'wasm-vips not installed: the export cooks images on the slower JS kernels (npm install wasm-vips@0.0.19, then export again)'] };
    }
    await fs.writeFile(path.join(staging, 'export-manifest.json'), `${JSON.stringify(plan, null, 2)}\n`);
    // Scanned before the Studio build goes in: that is Cascade's own code, the same for every export, and it
    // names file:// and .env itself. What comes from the project is the graph, the modules and the page.
    await scanForLeaks(staging, project.root);
    // A static host compresses for itself. Builds no longer write .br/.gz (Studio's server compresses at
    // serve time), but a dist/ from an older build may still hold them, so they stay filtered out.
    await fs.cp(path.join(studio, 'assets'), path.join(staging, 'assets'), { recursive: true, filter: (source) => !/\.(br|gz)$/.test(source) });
    if (base) await rebaseAssets(path.join(staging, 'assets'), base);
    // Like the Studio build, third-party code copied in after the leak scan.
    if (vips) {
      await fs.mkdir(path.join(staging, 'vendor', 'wasm-vips'), { recursive: true });
      for (const name of WASM_VIPS_BROWSER_FILES) await fs.copyFile(path.join(vips, name), path.join(staging, 'vendor', 'wasm-vips', name));
    }
    await replaceExport(staging, out);
  } catch (error) {
    await fs.rm(staging, { recursive: true, force: true });
    throw error;
  }
  return { plan, directory: out, manifest };
}
