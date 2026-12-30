// @vitest-environment jsdom
/** Cmd+G puts the selection in a Subnet and Cmd+Shift+G takes it out, in a canvas that loads that code on use. */
import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { expect, it } from 'vitest';
import { studioCanvasHost } from '@/editor/canvasHost';
import Canvas from '@cascade/canvas/Canvas.svelte';
import { Graph } from '@/nodes/Graph';
import { initializeNodeLibraries } from '@/nodes/initializeLibraries';

(globalThis as Record<string, unknown>).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
(globalThis as Record<string, unknown>).OffscreenCanvas ??= class {};

it('collapses the selected node and extracts it again', async () => {
  await initializeNodeLibraries();
  const graph = Graph.fromJSON({
    version: '0.2', connections: [],
    nodes: [{ id: 'a', module: 'cascade.core.Switch', source: 'stdlib', position: [0, 0] }],
  });
  const { container } = render(Canvas, { props: { host: studioCanvasHost, graph } });
  await fireEvent.mouseDown(container.querySelector('.node')!, { button: 0 });
  await fireEvent.mouseUp(window, { button: 0 });

  await fireEvent.keyDown(window, { key: 'g', metaKey: true });
  await waitFor(() => expect(graph.getNode('a')!.parent?.isNetwork()).toBe(true));

  await fireEvent.keyDown(window, { key: 'G', metaKey: true, shiftKey: true });
  await waitFor(() => expect(graph.getNode('a')!.parent).toBeNull());
  expect(graph.nodes.map(node => node.id)).toEqual(['a']);
});
