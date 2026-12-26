// @vitest-environment jsdom
import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import Inspector from '@/editor/Inspector.svelte';
import { Graph } from '@/nodes/Graph';
import { TextAnnotation } from '@/nodes/annotations/Text';

// Annotation classes report their type in PascalCase ('Text', 'Line', 'Polyline').
// The Inspector once compared against lowercase names, so a text note showed
// an empty panel and its colour row never appeared.
describe('Inspector on a text note', () => {
  it('shows the text note panel, with its colour rows', () => {
    const graph = new Graph();
    const note = new TextAnnotation('note1', graph);
    note.content = 'Colour note';
    graph.addAnnotation(note);

    const view = render(Inspector, { props: { annotation: note, graph } });

    expect(note.type).toBe('Text');
    expect(view.queryByText('Text Color')).not.toBeNull();
    expect(view.queryByText('Background Color')).not.toBeNull();
  });

  it('takes a colour, keeps the picker open and says the note changed', async () => {
    const graph = new Graph();
    const note = new TextAnnotation('note1', graph);
    note.style = { color: '#ffffff' };
    graph.addAnnotation(note);
    const onAnnotationEdited = vi.fn();
    const { container } = render(Inspector, { props: { annotation: note, graph, onAnnotationEdited } });
    const swatch = await waitFor(() => {
      const found = container.querySelector<HTMLElement>('.color-swatch');
      expect(found).not.toBeNull();
      return found!;
    });
    await fireEvent.click(swatch);
    const hex = container.querySelector<HTMLInputElement>('.hex-input')!;
    for (const colour of ['#00ff88', '#0000ff']) {
      await fireEvent.input(hex, { target: { value: colour } });
      expect(String(note.style?.color).toLowerCase()).toBe(colour);
      expect(container.querySelector('.hex-input')).toBe(hex);
      expect(hex.value.toLowerCase()).toBe(colour);
    }
    expect(onAnnotationEdited).toHaveBeenCalledTimes(2);
  });
});
