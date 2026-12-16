// @vitest-environment jsdom
import { fireEvent, render } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import MenuBar from '@/editor/MenuBar.svelte';

describe('MenuBar', () => {
  it('exposes browser file actions and project settings', async () => {
    const { getByRole, getByText } = render(MenuBar, {
      props: { documentName: 'Artwork' },
    });

    await fireEvent.click(getByRole('button', { name: 'File' }));

    expect(getByText('⌥N')).toBeTruthy();
    expect(getByText('⌥O')).toBeTruthy();
    expect(getByText('⌥S')).toBeTruthy();

    expect(getByRole('button', { name: /Project Settings/ })).toBeTruthy();
  });

  describe('Studio | Editor switch', () => {
    const actions = (props: Record<string, unknown>) => {
      const sent: string[] = [];
      const view = render(MenuBar, {
        props: { documentName: 'Artwork', ...props },
        events: { action: (e: CustomEvent<string>) => sent.push(e.detail) },
      });
      const segment = (name: string) => view.getByRole('button', { name, pressed: name === (props.editorMode ? 'Editor' : 'Studio') });
      return { sent, view, segment };
    };

    it('marks the current mode and flips with one click either way', async () => {
      const studio = actions({});
      await fireEvent.click(studio.segment('Studio'));
      await fireEvent.click(studio.segment('Editor'));
      expect(studio.sent).toEqual(['toggleEditorMode']);
      studio.view.unmount();

      const editor = actions({ editorMode: true });
      await fireEvent.click(editor.segment('Editor'));
      await fireEvent.click(editor.segment('Studio'));
      expect(editor.sent).toEqual(['toggleEditorMode']);
    });

    it('hands back to the export a Studio was opened from', async () => {
      const { sent, segment } = actions({ backToEditor: true });
      await fireEvent.click(segment('Editor'));
      expect(sent).toEqual(['backToEditor']);
    });

    it('is absent when no Studio answers', () => {
      const { view } = actions({ editorMode: true, frozen: true, studioReachable: false });
      expect(view.queryByRole('group', { name: 'Mode' })).toBeNull();
    });

    it('keeps the View menu entries', async () => {
      const { view } = actions({ backToEditor: true });
      await fireEvent.click(view.getByRole('button', { name: 'View' }));
      expect(view.getByRole('button', { name: 'Editor mode' })).toBeTruthy();
      expect(view.getByRole('button', { name: 'Back to Editor' })).toBeTruthy();
    });
  });
});
