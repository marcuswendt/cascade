/**
 * Where a project panel's compiled code comes from: Studio's server, or a
 * compiler the host sets (a frozen export has no server, and a dynamic import
 * never reaches its fetch stub). The panel counterpart of
 * `setProjectModuleCompiler`. Imports only the module loader, because
 * frozenStudio.ts runs before the rest of Studio loads.
 */
import { importCode } from '../engine/nodeModuleLoader';

type ProjectPanelCompiler = (name: string) => Promise<string>;

let panelCompiler: ProjectPanelCompiler | null = null;

export function setProjectPanelCompiler(compiler: ProjectPanelCompiler | null): void {
  panelCompiler = compiler;
}

export async function importProjectPanel(name: string): Promise<Record<string, unknown>> {
  if (panelCompiler) return importCode(await panelCompiler(name));
  return import(/* @vite-ignore */ `/api/panels/${encodeURIComponent(name)}/compiled`);
}
