/** What of Studio's chrome is left in Editor mode: which keys and which menu entries. */

type Key = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>;

/** Whether App's key handler may act on this key in Editor mode. `editor.shortcuts` are the Editor panel's own. */
export function editorKeyAllowed(event: Key, frozen: boolean): boolean {
  const key = event.key.toLowerCase();
  if (event.metaKey || event.ctrlKey) return !event.altKey && (key === 'z' || (key === '.' && !event.shiftKey));
  return event.altKey && !frozen && (key === 's' || (!event.shiftKey && (key === 'n' || key === 'o')));
}

const EDITOR_ACTIONS = new Set(['new', 'open', 'save', 'saveAs', 'openScene', 'saveScene', 'about', 'undo', 'redo', 'presentationMode', 'backToEditor', 'gallery']);
const SERVER_ACTIONS = new Set(['new', 'open', 'save', 'saveAs']);

/** A menu narrowed to what works in Editor mode, without leading, trailing or doubled separators. */
export function editorMenu<T extends { type?: string; action?: string }>(items: readonly T[], frozen: boolean, touch = false): T[] {
  // Presentation Mode hides the menu bar and only a key brings it back, so a touch screen is not offered it.
  const kept = items.filter(item => item.type === 'separator' || (!(touch && item.action === 'presentationMode') &&EDITOR_ACTIONS.has(item.action ?? '') && !(frozen && SERVER_ACTIONS.has(item.action ?? ''))));
  return kept.filter((item, index) => item.type !== 'separator' || (index > 0 && kept.slice(index + 1).some(next => next.type !== 'separator') && kept[index - 1].type !== 'separator'));
}
