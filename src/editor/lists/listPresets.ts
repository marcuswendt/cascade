/**
 * Presets and lists. A preset sets a list when its `values` has the list's id,
 * holding an array of items or the prop's text. A list it does not set may hold
 * someone's work, so applying the preset asks: keep the items, or replace them.
 */
import type { EditorDeclaration, EditorList, EditorPreset } from '../../../packages/contracts/src/index.js';
import { listText, parseListValue, type PropChange, type ReadProp } from './listItems';

const sets = (preset: EditorPreset, list: EditorList) => Object.prototype.hasOwnProperty.call(preset.values, list.id);

/** What the preset writes to the lists it sets; `presetChanges` covers published parameters only. */
export function presetListChanges(editor: EditorDeclaration | undefined, preset: EditorPreset): PropChange[] {
  return (editor?.lists ?? [])
    .filter(list => sets(preset, list))
    .map(list => ({ node: list.node, prop: list.prop, value: listText(preset.values[list.id]) }));
}

/**
 * The lists to ask about: not set by the preset, not named in its `keep` (the
 * author already chose), and holding at least one item now. `read` gives a
 * prop's current value (`graphReader`). Text that does not parse has no items
 * to count, so it is never asked about and stays as it is.
 */
export function presetListsNeedingChoice(editor: EditorDeclaration | undefined, preset: EditorPreset, read: ReadProp): EditorList[] {
  return (editor?.lists ?? []).filter(list => {
    if (sets(preset, list) || preset.keep?.includes(list.id)) return false;
    const parsed = parseListValue(listText(read(list.node, list.prop)), list);
    return parsed.ok && parsed.items.length > 0;
  });
}

/** Replace empties each list, even one with a `min`; keep writes nothing. */
export function applyListChoice(lists: readonly EditorList[], choice: 'keep' | 'replace'): PropChange[] {
  return choice === 'keep' ? [] : lists.map(list => ({ node: list.node, prop: list.prop, value: '[]' }));
}
