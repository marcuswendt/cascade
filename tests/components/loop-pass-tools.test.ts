// @vitest-environment jsdom
/** The viewer's control for which piece or step of a loop to look at, and that every reader follows it. */
import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import '@/editor/canvasHost';
import NodeUI from '@cascade/canvas/NodeUI.svelte';
import { panelLockStore, setSharedContext, sharedContextStore } from '@/editor/dockview/renderer';
import { studioMode } from '@/editor/editorMode';
import ViewerPanel from '@/editor/panels/ViewerPanel.svelte';
import LoopPassTools from '@/editor/viewport/LoopPassTools.svelte';
import CookInfoPanel from '@/editor/panels/CookInfoPanel.svelte';
import type { Graph } from '@/nodes/Graph';
import { registerDefinitionNodes } from '@/nodes/definition/DefinitionNode';
import { initializeNodeLibraries } from '@/nodes/initializeLibraries';
import { loopChoices } from '@/nodes/loopShown';
import type { DefinitionNodeRegistration } from '../../packages/runtime/src/types.js';
import { cook, loop, open, outputs, remap, wire, within } from '../studioLoopGraphs.js';

(globalThis as Record<string, unknown>).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
(globalThis as Record<string, unknown>).OffscreenCanvas ??= class {};

const any = { kind: 'data', type: 'any', default: 0 };
beforeAll(async () => {
  await initializeNodeLibraries();
  const node = (moduleId: string, type: string, make: (value: number) => unknown) => ({
    kind: 'definition-v1', moduleId,
    definition: { apiVersion: 1, runsOn: 'portable', inputs: { value: any }, outputs: { value: { kind: 'data', type } } },
    loadExecute: async () => ({ inputs, outputs: out }: any) => out.value.set(make(Number(inputs.value))),
  }) as unknown as DefinitionNodeRegistration;
  registerDefinitionNodes([
    node('cascade.passtest.Paid', 'any', value => value + 1),
    node('cascade.passtest.Picture', 'image', value => ({ path: `out/${value}.png`, size: [value * 10, 10], channels: 'rgba', depth: 'u8' })),
  ]);
});
beforeEach(() => { panelLockStore.set(new Map()); sharedContextStore.set(null); });
afterEach(() => { studioMode.set('studio'); vi.restoreAllMocks(); });

/** 1, 3, 7, 15...: each step doubles and adds one. */
const steps = (count: number, module = 'cascade.core.Remap') => open([
  loop({ initial: 0, steps: count }),
  within('previous', 'cascade.core.Previous'),
  within('map', module, module.endsWith('Remap') ? { inputs: remap } : {}),
  within('out', 'cascade.core.Output', { props: { outputIndex: 0 } }),
], [wire('previous', 'value', 'map', 'value'), wire('map', module.endsWith('Remap') ? 'result' : 'value', 'out', 'input')]);

const nested = () => open([
  loop({ initial: 0, steps: 2 }), within('previous', 'cascade.core.Previous'),
  within('inner', 'cascade.core.Feedback', { inputs: { steps: 3 } }),
  { ...within('innerPrevious', 'cascade.core.Previous'), parent: 'inner' },
  { ...within('map', 'cascade.core.Remap', { inputs: remap }), parent: 'inner' },
  { ...within('innerOut', 'cascade.core.Output', { props: { outputIndex: 0 } }), parent: 'inner' },
  within('out', 'cascade.core.Output', { props: { outputIndex: 0 } }),
], [wire('previous', 'value', 'inner', 'initial'), wire('innerPrevious', 'value', 'map', 'value'),
  wire('map', 'result', 'innerOut', 'input'), wire('inner', 'result', 'out', 'input')]);

async function view(graph: Graph, id: string, controls = 1) {
  setSharedContext({
    graph, selectedNode: graph.getNode(id)!, selectedAnnotation: null, activeTool: 'select',
    activeLibrary: null, documentName: 'test', presentationMode: false,
  });
  const { container } = render(ViewerPanel, { props: { panelId: 'viewer', panelApi: {} } });
  const fields = () => [...container.querySelectorAll<HTMLInputElement>('.loop-passes input')];
  await waitFor(() => expect(fields()).toHaveLength(controls));
  return {
    container, fields,
    text: () => [...container.querySelectorAll('.pass')].map(pass => pass.textContent!.replace(/[‹›\s]+/g, ' ').trim()).join(' '),
    /** The number the viewer shows for the node. */
    number: () => Number(container.querySelector<HTMLInputElement>('.typed-viewer input')?.value),
    async type(value: string, at = 0) { await fireEvent.change(fields()[at], { target: { value } }); },
  };
}

describe('which pass of a loop to look at', () => {
  it('counts from 1, opens on the last, and shows what is typed', async () => {
    const graph = await steps(4);
    const before = outputs(graph);
    const viewer = await view(graph, 'map');
    expect([viewer.text(), viewer.fields()[0].value]).toEqual(['Step of 4', '4']);
    expect(viewer.fields()[0].getAttribute('aria-label')).toBe('Step of loop to look at, 1 to 4');
    await waitFor(() => expect(viewer.number()).toBe(15));
    await viewer.type('2');
    await waitFor(() => expect(viewer.number()).toBe(3));
    expect(outputs(graph)).toEqual(before);
  });

  it('lets go of the number once it is typed, or it would take no drag', async () => {
    const graph = await steps(4);
    const viewer = await view(graph, 'map');
    viewer.fields()[0].focus();
    expect(document.activeElement).toBe(viewer.fields()[0]);
    await viewer.type('2');
    expect(document.activeElement).not.toBe(viewer.fields()[0]);
    expect(viewer.fields()[0].value).toBe('2');
  });

  it('steps, and follows the last again once it is back there', async () => {
    const graph = await steps(4);
    const { container, fields } = await view(graph, 'map');
    const box = graph.getNode('loop')!;
    const press = (label: string) => fireEvent.click(container.querySelector(`.loop-passes [aria-label="${label}"]`)!);
    await press('Decrease');
    expect([fields()[0].value, loopChoices.get(box)]).toEqual(['3', 2]);
    await press('Increase');
    expect([fields()[0].value, loopChoices.has(box)]).toEqual(['4', false]);
  });

  it('keeps a typed number inside the loop, and puts back what is not one', async () => {
    const graph = await steps(4);
    const viewer = await view(graph, 'map');
    await viewer.type('0');
    expect(viewer.fields()[0].value).toBe('1');
    await viewer.type('');
    expect(viewer.fields()[0].value).toBe('1');
    await viewer.type('99');
    expect(viewer.fields()[0].value).toBe('4');
  });

  it('has one control per loop, outermost first', async () => {
    const graph = await nested();
    const viewer = await view(graph, 'map', 2);
    expect(viewer.text()).toBe('loop Step of 2 inner Step of 3');
    await viewer.type('1', 1);
    await waitFor(() => expect(viewer.number()).toBe(15));
    await viewer.type('1', 0);
    await waitFor(() => expect(viewer.number()).toBe(1));
  });

  it('says so when the choice has to wait for the loop to run', async () => {
    const graph = await steps(3, 'cascade.passtest.Paid');
    const viewer = await view(graph, 'map');
    const status = () => viewer.container.querySelector('.loop-passes [role="status"]')!.textContent;
    expect(status()).toBe('');
    await viewer.type('1');
    await waitFor(() => expect(status()).toBe('Shows the next time the loop runs'));
    expect(viewer.fields()[0].value).toBe('1');
    graph.getNode('loop')!.markDirty();
    await cook(graph);
    await waitFor(() => expect(status()).toBe(''));
    await waitFor(() => expect(viewer.number()).toBe(1));
  });

  it('calls a For Each pass a piece', async () => {
    const graph = await open([
      { id: 'grid', module: 'cascade.geo.Grid' }, { id: 'loop', module: 'cascade.geo.ForEach' },
      within('piece', 'cascade.geo.Piece'), within('out', 'cascade.core.Output', { props: { outputIndex: 0 } }),
    ], [wire('grid', 'geometry', 'loop', 'geometry'), wire('piece', 'geometry', 'out', 'input')]);
    // Alone: the viewer draws geometry on a canvas, which jsdom has not got.
    const { container } = render(LoopPassTools, { props: { graph, node: graph.getNode('piece')! } });
    expect(container.querySelector('input')!.getAttribute('aria-label')).toMatch(/^Piece of loop to look at, 1 to \d+$/);
  });

  it('is not there outside a loop, on the loop itself, or in Editor mode', async () => {
    const graph = await steps(2);
    await view(graph, 'loop', 0);
    studioMode.set('editor');
    // Editor mode's frame draws on a canvas, which jsdom has not got.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(new Proxy({}, { get: () => () => {} }) as never);
    const { fields } = await view(graph, 'map', 0);
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(fields()).toHaveLength(0);
  });
});

it('Cook Info and the port hover describe the same pass', async () => {
  const graph = await open([
    loop({ initial: 0, steps: 3 }), within('previous', 'cascade.core.Previous'),
    within('map', 'cascade.core.Remap', { inputs: remap }),
    within('picture', 'cascade.passtest.Picture'),
    within('out', 'cascade.core.Output', { props: { outputIndex: 0 } }),
  ], [wire('previous', 'value', 'map', 'value'), wire('map', 'result', 'picture', 'value'), wire('map', 'result', 'out', 'input')]);
  const { chooseLoopPass } = await import('@/nodes/definition/loopView');
  const node = graph.getNode('picture')!;
  setSharedContext({ graph, selectedNode: node, selectedAnnotation: null, activeTool: 'select', activeLibrary: null, documentName: 'test', presentationMode: false });
  const info = render(CookInfoPanel, { props: { panelId: 'info', panelApi: {} } }).container;
  await waitFor(() => expect(info.textContent).toContain('70 × 10'));
  // The picture node is not a built-in, so the choice waits for the loop's next cook.
  await chooseLoopPass(graph.getNode('loop')!, graph as never, 0);
  graph.getNode('loop')!.markDirty();
  await cook(graph);
  await waitFor(() => expect(info.textContent).toContain('10 × 10'));

  const { studioCanvasHost } = await import('@/editor/canvasHost');
  const seen: unknown[] = [];
  const facts = studioCanvasHost.portFacts;
  const { geometryFacts } = facts;
  facts.geometryFacts = value => { seen.push(value); return geometryFacts(value); };
  try {
    const map = render(NodeUI, { props: { node: graph.getNode('map')! } }).container;
    for (const port of map.querySelectorAll('.port, [class*="port"]')) await fireEvent.mouseEnter(port);
    expect(seen).toContain(1);
    expect(seen).not.toContain(7);
  } finally { facts.geometryFacts = geometryFacts; }
});
