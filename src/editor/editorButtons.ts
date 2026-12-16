/**
 * Editor mode's scripted buttons and linked controls (contracts editorScripts.ts).
 * A button stands in the panel as a row with no node, so grouping, tabs and the
 * Build panel place it as they place any parameter; an edit of that view is split
 * back into `editor.buttons`. Writes go by published id, to this editor's own
 * published parameters only.
 */
import { linkedChanges, type EditorButton, type EditorDeclaration, type PublishedParameter } from '../../packages/contracts/src/index.js';

type Change = { node: string; prop: string; value: unknown };

/** The editor with each button as a row (`node` and `prop` empty) after its parameters; the same object without buttons. */
export function withButtonRows(editor: EditorDeclaration | undefined): EditorDeclaration | undefined {
  if (!editor?.buttons?.length) return editor;
  const rows = editor.buttons.map(button => ({ ...button, node: '', prop: '' }) as unknown as PublishedParameter);
  return { ...editor, parameters: [...(editor.parameters ?? []), ...rows] };
}

/** An edit of the `withButtonRows` view as a real section: the button rows go back into `buttons`, actions kept. */
export function withoutButtonRows(view: EditorDeclaration, ids: ReadonlySet<string>): EditorDeclaration {
  if (!ids.size) return view;
  const parameters = (view.parameters ?? []).filter(parameter => !ids.has(parameter.id));
  const buttons = (view.parameters ?? []).filter(parameter => ids.has(parameter.id)).map(row => {
    const { node, prop, ...button } = row as PublishedParameter & EditorButton;
    void node; void prop;
    return button as EditorButton;
  });
  return { ...view, parameters, buttons };
}

/** Published-id changes as node/prop writes, for the parameters this editor publishes. */
export function idChanges(editor: EditorDeclaration | undefined, changes: Readonly<Record<string, unknown>>): Change[] {
  return (editor?.parameters ?? []).filter(parameter => parameter.id in changes)
    .map(parameter => ({ node: parameter.node, prop: parameter.prop, value: changes[parameter.id] }));
}

/** What the links write after these node/prop writes, as more node/prop writes. */
export function linkWrites(editor: EditorDeclaration | undefined, changes: readonly Change[], values: Readonly<Record<string, unknown>>): Change[] {
  if (!editor?.links?.length) return [];
  const byId: Record<string, unknown> = {};
  for (const change of changes)
    for (const parameter of editor.parameters ?? [])
      if (parameter.node === change.node && parameter.prop === change.prop) byId[parameter.id] = change.value;
  return idChanges(editor, linkedChanges(editor, byId, values));
}
