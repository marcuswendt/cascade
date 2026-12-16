import { describe, expect, it } from 'vitest';
import { editorKeyAllowed, editorMenu } from '@/editor/editorChrome';

const key = (name: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey', boolean>> = {}) =>
  ({ key: name, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods });

describe('Editor mode chrome', () => {
  it('keeps undo, redo and presentation mode', () => {
    for (const frozen of [false, true])
      for (const event of [key('z', { metaKey: true }), key('Z', { metaKey: true, shiftKey: true }), key('.', { ctrlKey: true })])
        expect(editorKeyAllowed(event, frozen)).toBe(true);
  });

  it('ignores graph, node, tool, panel, focus, colour, close and layout keys', () => {
    for (const name of ['c', 'v', 'h', 'b', 'k', 'Tab', 'Delete', 'Escape']) expect(editorKeyAllowed(key(name), false), name).toBe(false);
    for (const name of ['b', '/', ';', ',', 'd', 'w', '1', '7']) expect(editorKeyAllowed(key(name, { metaKey: true }), false), name).toBe(false);
    for (const name of ['t', 'i', 'g', 'l', 'p', 'b', 'k', 'h']) expect(editorKeyAllowed(key(name, { altKey: true }), false), name).toBe(false);
    expect(editorKeyAllowed(key('P', { metaKey: true, shiftKey: true }), false)).toBe(false);
  });

  it('keeps the file keys in a local Editor mode only', () => {
    for (const event of [key('n', { altKey: true }), key('o', { altKey: true }), key('s', { altKey: true }), key('S', { altKey: true, shiftKey: true })]) {
      expect(editorKeyAllowed(event, false)).toBe(true);
      expect(editorKeyAllowed(event, true)).toBe(false);
    }
  });

  it('narrows a menu and tidies its separators', () => {
    const line = { type: 'separator' };
    const file = [{ action: 'new' }, { action: 'save' }, { action: 'versionHistory' }, line, { action: 'openScene' }, line, { action: 'projectSettings' }, line, { action: 'about' }];
    expect(editorMenu(file, false).map(item => ('action' in item ? item.action : '-'))).toEqual(['new', 'save', '-', 'openScene', '-', 'about']);
    expect(editorMenu(file, true).map(item => ('action' in item ? item.action : '-'))).toEqual(['openScene', '-', 'about']);
  });

  it('keeps the way back to the editor this Studio was opened from', () => {
    const view = [{ action: 'toggleEditorMode' }, { type: 'separator' }, { action: 'backToEditor' }, { type: 'separator' }, { action: 'focusGraph' }];
    expect(editorMenu(view, false)).toEqual([{ action: 'backToEditor' }]);
  });

  it('keeps the way back to the Gallery, in a frozen export too', () => {
    const view = [{ action: 'gallery' }, { type: 'separator' }, { action: 'focusGraph' }];
    expect(editorMenu(view, false)).toEqual([{ action: 'gallery' }]);
    expect(editorMenu(view, true)).toEqual([{ action: 'gallery' }]);
  });

  it('does not offer Presentation Mode on a touch screen, which has no key to leave it', () => {
    const view = [{ action: 'presentationMode' }];
    expect(editorMenu(view, false)).toEqual(view);
    expect(editorMenu(view, false, true)).toEqual([]);
  });
});
