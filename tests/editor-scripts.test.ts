import { describe, expect, it } from 'vitest';
import { buttonChanges, linkedChanges, validateEditorKeys, type EditorButton, type EditorDeclaration } from '../packages/contracts/src/index.js';
import { idChanges, linkWrites, withButtonRows, withoutButtonRows } from '../src/editor/editorButtons';
import { graphReplaced, loadedValues } from '../src/editor/loadedValues';

const p = (id: string, extra: Record<string, unknown> = {}) => ({ id, node: 'n', prop: id, ...extra });
const editor = (extra: Partial<EditorDeclaration> = {}): EditorDeclaration => ({
  id: 'e',
  parameters: [
    p('size', { min: 0, max: 10, group: 'Shape' }), p('depth', { min: 0, max: 100, group: 'Shape' }),
    p('mode', { control: 'select', options: ['a', 'b', 'c'] }), p('count', { control: 'int', min: 1, max: 5 }), p('on', { control: 'bool' }),
  ] as EditorDeclaration['parameters'],
  ...extra,
});
const codes = (declaration: EditorDeclaration) => validateEditorKeys(declaration).filter(issue => issue.severity === 'error').map(issue => issue.code);
const press = (declaration: EditorDeclaration, button: EditorButton, values: Record<string, unknown>, random = () => 0.5) =>
  buttonChanges(declaration, button, values, { size: 1, depth: 2, mode: 'a', count: 1, on: false }, random);

describe('scripted buttons', () => {
  const values = { size: 4, depth: 50, mode: 'c', count: 3, on: true };
  it('resets a group, sets, steps a select (wrapping), copies and randomises within range', () => {
    const e = editor();
    expect(press(e, { id: 'r', actions: [{ do: 'reset', group: 'Shape' }] }, values)).toEqual({ size: 1, depth: 2 });
    expect(press(e, { id: 's', actions: [{ do: 'set', values: { size: 3, mode: 'b' } }, { do: 'set', params: ['count'], value: 99 }] }, values))
      .toEqual({ size: 3, mode: 'b', count: 5 });
    expect(press(e, { id: 'n', actions: [{ do: 'step', params: ['mode'] }] }, values)).toEqual({ mode: 'a' });
    expect(press(e, { id: 'c', actions: [{ do: 'copy', from: 'size', params: ['depth'] }] }, values)).toEqual({ depth: 4 });
    expect(press(e, { id: 'x', actions: [{ do: 'randomise', params: ['size', 'count', 'mode', 'on'] }] }, values, () => 0.75))
      .toEqual({ size: 7.5, count: 4, mode: 'c', on: false });
    expect(press(e, { id: 'q', actions: [{ do: 'set', params: ['depth'], expression: 'size * 2 + 1' }] }, values)).toEqual({ depth: 9 });
  });

  it('reports targets outside the editor, bad actions and duplicate ids as declaration errors', () => {
    expect(codes(editor({ buttons: [{ id: 'b', actions: [{ do: 'set', params: ['ghost'], value: 1 }] }] }))).toContain('editor/button-target');
    expect(codes(editor({ buttons: [{ id: 'b', actions: [{ do: 'reset', group: 'Nowhere' }] }] }))).toContain('editor/button-target');
    expect(codes(editor({ buttons: [{ id: 'b', actions: [{ do: 'fetch' } as never] }] }))).toContain('editor/button-action');
    expect(codes(editor({ buttons: [{ id: 'size', actions: [{ do: 'reset', params: ['size'] }] }] }))).toContain('editor/duplicate-button');
    expect(codes(editor({ buttons: [{ id: 'b', actions: [{ do: 'set', params: ['size'], expression: 'window.alert(1)' }] }] }))).toContain('editor/expression');
    expect(codes(editor({ buttons: [{ id: 'b', actions: [{ do: 'set', params: ['size'], expression: 'constructor(1)' }] }] }))).toContain('editor/expression');
    expect(codes(editor({ buttons: [{ id: 'b', actions: [{ do: 'reset', group: 'Shape' }] }] }))).toEqual([]);
  });
});

describe('linked controls', () => {
  it('mirrors, offsets, scales and evaluates expressions, clamped and chained', () => {
    const e = editor({ links: [
      { from: 'size', to: 'depth', mode: 'scale', by: 20 },
      { from: 'depth', to: 'count', mode: 'expression', expression: 'value / 25' },
    ] });
    expect(linkedChanges(e, { size: 2 }, { size: 4, depth: 50, count: 3 })).toEqual({ depth: 40, count: 2 });
    expect(linkedChanges(e, { size: 9 }, {})).toEqual({ depth: 100, count: 4 });
    expect(linkedChanges(editor({ links: [{ from: 'size', to: ['depth'], mode: 'offset', by: 1 }] }), { size: 3 }, {})).toEqual({ depth: 4 });
    expect(linkedChanges(editor({ links: [{ from: 'mode', to: 'depth' }] }), { mode: 'b' }, {})).toEqual({ depth: 'b' });
  });

  it('a button press includes what its links write', () => {
    const e = editor({ links: [{ from: 'size', to: 'depth', mode: 'offset', by: 10 }] });
    expect(press(e, { id: 'r', actions: [{ do: 'set', params: ['size'], value: 5 }] }, {})).toEqual({ size: 5, depth: 15 });
  });

  it('reports cycles, double drivers and outside params at load, and skips a cycle at run time', () => {
    const cycle = editor({ links: [{ from: 'size', to: 'depth' }, { from: 'depth', to: 'size' }] });
    expect(codes(cycle)).toContain('editor/link-cycle');
    expect(linkedChanges(cycle, { size: 2 }, {})).toEqual({});
    expect(codes(editor({ links: [{ from: 'size', to: 'depth' }, { from: 'count', to: 'depth' }] }))).toContain('editor/link-target');
    expect(codes(editor({ links: [{ from: 'size', to: 'other-graph.size' }] }))).toContain('editor/link-param');
    expect(codes(editor({ links: [{ from: 'size', to: 'depth', mode: 'expression', expression: 'value + secret' }] }))).toContain('editor/expression');
    expect(codes(editor({ links: [{ from: 'size', to: 'depth', mode: 'scale' }] }))).toContain('editor/link-mode');
    expect(codes(editor({ links: [{ from: 'size', to: 'depth', mode: 'expression', expression: 'clamp(value * 3, 0, 50)' }] }))).toEqual([]);
  });
});

describe('Studio wiring', () => {
  const button = { id: 'go', group: 'Shape', actions: [{ do: 'reset' as const, params: ['size'] }] };
  it('places buttons as rows and splits an edit of that view back into buttons', () => {
    const e = editor({ buttons: [button] });
    const view = withButtonRows(e)!;
    expect(view.parameters?.map(row => row.id)).toContain('go');
    const moved = { ...view, parameters: view.parameters!.map(row => (row.id === 'go' ? { ...row, group: 'Other' } : row)) };
    const back = withoutButtonRows(moved, new Set(['go']));
    expect(back.parameters?.map(row => row.id)).not.toContain('go');
    expect(back.buttons).toEqual([{ ...button, group: 'Other' }]);
    expect(withButtonRows(editor())).toEqual(editor());
  });
  it('turns link results into node/prop writes', () => {
    const e = editor({ links: [{ from: 'size', to: 'depth', mode: 'scale', by: 10 }] });
    expect(linkWrites(e, [{ node: 'n', prop: 'size', value: 3 }], { size: 1, depth: 10 })).toEqual([{ node: 'n', prop: 'depth', value: 30 }]);
    expect(idChanges(e, { mode: 'b' })).toEqual([{ node: 'n', prop: 'mode', value: 'b' }]);
  });
  it('keeps loaded values across a restore from history, and starts afresh on open', () => {
    const make = (size: number) => ({ editor: editor(), getNode: () => ({ parameters: [{ name: 'size', value: size }] }) });
    const opened = make(1), undone = make(7), reopened = make(9);
    graphReplaced(undefined, opened, true);
    graphReplaced(opened, undone, false);
    expect(loadedValues(undone).size).toBe(1);
    graphReplaced(undone, reopened, true);
    expect(loadedValues(reopened).size).toBe(9);
  });
});
