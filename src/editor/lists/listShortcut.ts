/** Shortcuts that cycle a field of the selected list item (`EditorShortcut.field`). */
import type { EditorDeclaration, EditorShortcut } from '../../../packages/contracts/src/index.js';
import { shortcutChanges, type ParameterSource } from '../publishedRows';
import type { EditorSelection } from '../stores/editorSelection';
import { cycleFieldValue } from './listFields';
import { graphReader, itemIdOf, listText, parseListValue, serializeListValue, type PropChange } from './listItems';

/**
 * What a shortcut with a `field` writes: the list's whole new text, with the
 * selected item's field cycled. When the selection is empty, on another list,
 * on a `fixed:` entry or on an item that is gone, it is what the shortcut does
 * to the published parameter named by `param`. Null when neither applies.
 */
export function fieldShortcutChange(
  editor: EditorDeclaration | undefined,
  shortcut: EditorShortcut,
  selection: EditorSelection | null,
  graph: ParameterSource,
): PropChange | null {
  const { field, cycle } = shortcut;
  if (field === undefined || cycle === undefined) return null;
  const list = editor?.lists?.find(candidate => candidate.id === (shortcut.list ?? shortcut.param));
  if (list && selection?.nodeId === list.node && selection.prop === list.prop) {
    const parsed = parseListValue(listText(graphReader(graph)(list.node, list.prop)), list);
    const items = parsed.ok ? parsed.items : [];
    const index = items.findIndex((item, at) => itemIdOf(list, item, at) === selection.itemId);
    if (index >= 0) {
      const value = cycleFieldValue(list, items[index], field, cycle);
      if (value === undefined) return null;
      const next = items.map((item, at) => (at === index ? { ...item, [field]: value } : item));
      return { node: list.node, prop: list.prop, value: serializeListValue(next) };
    }
  }
  return shortcutChanges(graph, editor, shortcut)[0] ?? null;
}
