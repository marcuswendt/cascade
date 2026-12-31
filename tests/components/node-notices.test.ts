// @vitest-environment jsdom
/** What nodes said with `context.warn`, over the picture in the viewer. */
import { render, waitFor } from '@testing-library/svelte';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import '@/editor/canvasHost';
import { panelLockStore, setSharedContext, sharedContextStore } from '@/editor/dockview/renderer';
import ViewerPanel from '@/editor/panels/ViewerPanel.svelte';
import type { Graph } from '@/nodes/Graph';
import { registerDefinitionNodes } from '@/nodes/definition/DefinitionNode';
import { initializeNodeLibraries } from '@/nodes/initializeLibraries';
import type { DefinitionNodeRegistration } from '../../packages/runtime/src/types.js';
import { cook, edit, loop, open, wire, within, type Entry, type Wire } from '../studioLoopGraphs.js';

(globalThis as Record<string, unknown>).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
(globalThis as Record<string, unknown>).OffscreenCanvas ??= class {};

beforeAll(async () => {
  // jsdom has no canvas, and the viewer's Fill draws on one.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(new Proxy({}, { get: () => () => {} }) as never);
  await initializeNodeLibraries();
  registerDefinitionNodes([{
    kind: 'definition-v1', moduleId: 'cascade.noticetest.Say',
    definition: {
      apiVersion: 1, runsOn: 'portable',
      inputs: { in: { kind: 'data', type: 'any', default: null }, say: { kind: 'data', type: 'string', default: '' }, tick: { kind: 'data', type: 'float', default: 0 } },
      outputs: { out: { kind: 'data', type: 'any' } },
    },
    loadExecute: async () => async ({ inputs, outputs, warn }: any) => {
      for (const message of inputs.say.split('|')) if (message) warn(message);
      outputs.out.set(1);
    },
  } as unknown as DefinitionNodeRegistration]);
});
beforeEach(() => { panelLockStore.set(new Map()); sharedContextStore.set(null); });

const say = (id: string, message = ''): Entry => ({ id, module: 'cascade.noticetest.Say', inputs: { say: message } });
const feeds = (from: string, to: string): Wire => wire(from, 'out', to, 'in');
const show = (graph: Graph, id: string) => setSharedContext({
  graph, selectedNode: graph.getNode(id)!, selectedAnnotation: null, activeTool: 'select',
  activeLibrary: null, documentName: 'test', presentationMode: false,
});

/** A viewer on `id`, once the notices' own code has loaded. */
async function view(graph: Graph, id: string) {
  show(graph, id);
  const { container } = render(ViewerPanel, { props: { panelId: 'viewer', panelApi: {} } });
  await waitFor(() => expect(container.querySelector('.notices-place')).not.toBeNull());
  const place = () => container.querySelector('.notices-place')!;
  return { place, lines: () => [...place().querySelectorAll('p')].map(line => line.textContent) };
}
/** Long enough for the scheduler's news to be read and drawn. */
const drawn = () => new Promise<void>(done => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done))); });

describe("the viewer's notices", () => {
  it('shows what the viewed node said, for a screen reader too, and goes when it no longer says it', async () => {
    const graph = await open([say('a', 'not lit')], []);
    const viewer = await view(graph, 'a');
    expect(viewer.lines()).toEqual(['not lit']);
    expect(viewer.place().getAttribute('role')).toBe('status');
    edit(graph, 'a', 'say', '');
    await cook(graph);
    await waitFor(() => expect(viewer.lines()).toEqual([]));
  });

  it('shows nothing where nothing was said', async () => {
    const viewer = await view(await open([say('a')], []), 'a');
    await drawn();
    expect(viewer.place().childElementCount).toBe(0);
  });

  it('names a node behind the viewed one, and follows the selection', async () => {
    const graph = await open([say('a', 'not lit'), say('b'), say('other')], [feeds('a', 'b')]);
    const viewer = await view(graph, 'b');
    expect(viewer.lines()).toEqual(['a: not lit']);
    show(graph, 'other');
    await waitFor(() => expect(viewer.lines()).toEqual([]));
    show(graph, 'a');
    await waitFor(() => expect(viewer.lines()).toEqual(['not lit']));
  });

  it('gives a message several nodes said one line', async () => {
    const graph = await open([say('a', 'not lit'), say('b', 'not lit'), say('c', 'not lit'), say('d')], [feeds('a', 'b'), feeds('b', 'c'), feeds('c', 'd')]);
    const viewer = await view(graph, 'd');
    expect(viewer.lines()).toEqual(['c and 2 more: not lit']);
    show(graph, 'c');
    await waitFor(() => expect(viewer.lines()).toEqual(['This node and 2 more: not lit']));
  });

  it('shows three messages and counts the rest', async () => {
    const viewer = await view(await open([say('a', 'one|two|three|four|five')], []), 'a');
    expect(viewer.lines()).toEqual(['one', 'two', 'three', '+2 more']);
  });

  it('shows what a node inside a loop said', async () => {
    const graph = await open([
      loop({ initial: 0, steps: 2 }), within('previous', 'cascade.core.Previous'),
      { ...say('inner', 'not lit'), parent: 'loop' }, within('out', 'cascade.core.Output', { props: { outputIndex: 0 } }),
    ], [wire('previous', 'value', 'inner', 'in'), wire('inner', 'out', 'out', 'input')]);
    const viewer = await view(graph, 'loop');
    expect(viewer.lines()).toEqual(['inner: not lit']);
  });

  it('is not drawn again by a cook that says the same', async () => {
    const graph = await open([say('a', 'not lit'), say('b')], [feeds('a', 'b')]);
    const viewer = await view(graph, 'b');
    await drawn();
    const changes: MutationRecord[] = [];
    const watch = new MutationObserver(records => changes.push(...records));
    watch.observe(viewer.place(), { childList: true, subtree: true, characterData: true, attributes: true });
    for (let tick = 1; tick <= 5; tick += 1) {
      edit(graph, 'a', 'tick', tick);
      await cook(graph);
      await drawn();
    }
    expect([...changes, ...watch.takeRecords()]).toEqual([]);
    expect(viewer.lines()).toEqual(['a: not lit']);
    watch.disconnect();
  });
});
