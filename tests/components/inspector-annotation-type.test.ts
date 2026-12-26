// @vitest-environment jsdom
import { render } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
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
});
