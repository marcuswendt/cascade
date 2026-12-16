// @vitest-environment jsdom
import { render } from '@testing-library/svelte';
import { afterEach, describe, expect, it } from 'vitest';
import Viewer from '@/editor/Viewer.svelte';
import { studioMode } from '@/editor/editorMode';
import { Graph } from '@/nodes/Graph';
import { Node } from '@/nodes/Node';

class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as Record<string, unknown>).ResizeObserver ??= StubResizeObserver;

const svg = (id: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><g id="${id}"/></svg>`;

async function shown(mode: 'studio' | 'editor', declared = true) {
  const graph = new Graph();
  const node = new Node('swatch', 'project.Swatch', graph);
  const cook = (n: any) => {
    n.out('draft', 'param', { type: 'string' }).setValue(svg('draft'));
    n.out('final', 'param', { type: 'string' }).setValue(svg('final'));
  };
  cook(node);
  node.setFunction(cook);
  graph.addElement(node);
  if (declared) (graph as any).editor = { id: 'e', parameters: [], outputs: [{ id: 'o', node: 'swatch', port: 'final', format: 'svg', view: true }] };
  studioMode.set(mode);
  await graph.execute(node);
  const { container } = render(Viewer, { props: { graph, selectedNode: node } });
  await new Promise(resolve => setTimeout(resolve, 300));
  return decodeURIComponent(container.querySelector<HTMLImageElement>('img[data-cascade-src]')?.src ?? '');
}

afterEach(() => studioMode.set('studio'));

describe('viewer draws an SVG string output', () => {
  it('as a picture in Studio', async () => {
    expect(await shown('studio', false)).toContain('id="draft"');
  });
  it('opening on the output the editor declares as its view', async () => {
    expect(await shown('studio')).toContain('id="final"');
  });
  it('and in Editor mode shows the declared view output', async () => {
    expect(await shown('editor')).toContain('id="final"');
  });
});
