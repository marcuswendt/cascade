import type { EditorPanelDeclaration } from '../../packages/contracts/src/index.js';

/**
 * The project panel an `editor.panel` names. Studio's panel host loads
 * `panels/<name>/index.ts`, so only a module there can be shown in Studio.
 * In its own file because the `--studio` export asks the same question.
 */
export function editorProjectPanel(panel: EditorPanelDeclaration | undefined): string | undefined {
  const match = panel?.module.replace(/^\.\//, '').match(/^panels\/([^/]+)(?:\/index\.(?:ts|js|svelte))?$/);
  return match?.[1];
}
