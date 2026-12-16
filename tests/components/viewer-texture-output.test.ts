// @vitest-environment jsdom
import { render } from '@testing-library/svelte';
import { beforeEach, describe, expect, it } from 'vitest';
import type { TextureHandle } from '@cascade/contracts';
import { TextureStore } from '../../packages/runtime/src/textures.js';
import Viewer from '@/editor/Viewer.svelte';
import CoreValue from '@/editor/components/CoreValue.svelte';
import { studioMode } from '@/editor/editorMode';
import { channelCount, channelsOf, choiceFor, formatNumber, rangeFor, shownOf, textureProblem } from '@/editor/textureChoices';
import { valueFingerprint } from '@/editor/viewerKeys';
import { Graph } from '@/nodes/Graph';
import { Node } from '@/nodes/Node';

class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as Record<string, unknown>).ResizeObserver ??= StubResizeObserver;

/** A store on a device that makes empty objects: enough for every decision that is not a pixel. */
function maker() {
  const roots: unknown[] = [];
  const device = { createTexture: () => ({ destroy() {} }) };
  const store = new TextureStore({ roots: () => roots, has: () => true });
  return {
    make(width: number, height: number, format = 'rgba16float', layers = 1): TextureHandle {
      const cook = store.begin('maker', 'maker', { device } as never, {});
      const handle = (cook.gpu as any).outputTexture('color', { width, height, format, layers });
      roots.push(handle);
      cook.end();
      return handle;
    },
    recycle() { roots.length = 0; store.collect(); },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

describe('what the Viewer shows of a texture', () => {
  it('knows the channels of every format it draws', () => {
    expect(['rgba16float', 'rgba32float', 'r32float', 'r16float', 'rg16float', 'rgba8unorm', 'bgra8unorm'].map(channelCount))
      .toEqual([4, 4, 1, 1, 2, 4, 4]);
    expect(channelsOf('r32float')).toEqual(['r']);
    expect(channelsOf('rg16float')).toEqual(['rgb', 'r', 'g']);
    expect(['rgba32uint', 'depth32float', 'bc1-rgba-unorm'].map(channelCount)).toEqual([0, 0, 0]);
  });

  it('opens three or four channels at 0 to 1 when they fit, and everything else on Auto', () => {
    expect(rangeFor({}, 'rgba16float', { lo: 0, hi: 1 })).toBe('unit');
    expect(rangeFor({}, 'rgba16float', { lo: -0.1, hi: 1 })).toBe('auto');
    expect(rangeFor({}, 'rgba16float', { lo: 0, hi: 1.5 })).toBe('auto');
    expect(rangeFor({}, 'r16float', { lo: 0, hi: 1 })).toBe('auto');
    expect(rangeFor({}, 'rg16float', { lo: 0, hi: 1 })).toBe('auto');
    expect(rangeFor({ range: 'unit' }, 'r16float', { lo: 0, hi: 9 })).toBe('unit');
  });

  it('remembers choices per output and drops one the texture no longer has', () => {
    Object.assign(choiceFor('a:color'), { channel: 'a', layer: 3 });
    expect(choiceFor('b:color')).toEqual({});
    expect(shownOf(choiceFor('a:color'), { format: 'rgba16float', layers: 4 })).toEqual({ channel: 'a', layer: 3 });
    expect(shownOf(choiceFor('a:color'), { format: 'r16float', layers: 2 })).toEqual({ channel: 'r', layer: 1 });
  });

  it('says in one line why there is no picture', () => {
    const textures = maker();
    const nothing = 'This stage made nothing for the current settings';
    expect(textureProblem(undefined, 'clean')).toBe(nothing);
    expect(textureProblem(undefined, 'error')).toContain('failed');
    expect(textureProblem(textures.make(1, 1), 'clean')).toBe(nothing);
    expect(textureProblem(textures.make(8, 8, 'rgba32uint'), 'clean')).toContain('rgba32uint');
    const live = textures.make(8, 8);
    expect(textureProblem(live, 'clean')).toBeNull();
    textures.recycle();
    expect(textureProblem(live, 'clean')).toContain('gone');
  });

  it('prints a 32-bit float without noise, and tells two cooks apart', () => {
    expect([Math.fround(0.1), 2, -0.5, NaN].map(formatNumber)).toEqual(['0.1', '2', '-0.5', 'NaN']);
    const textures = maker();
    expect(valueFingerprint(textures.make(8, 8))).not.toBe(valueFingerprint(textures.make(8, 8)));
  });
});

describe('a texture output in the Viewer', () => {
  beforeEach(() => studioMode.set('studio'));

  async function shown(name: string, ports: Record<string, [string, unknown]>) {
    const graph = new Graph();
    const node = new Node(name, 'project.Stage', graph);
    const cook = (n: any) => {
      for (const [port, [type, value]] of Object.entries(ports)) n.out(port, 'param', { type }).setValue(value);
    };
    cook(node);
    node.setFunction(cook);
    graph.addElement(node);
    await graph.execute(node);
    const view = render(Viewer, { props: { graph, selectedNode: node } });
    await settle();
    return { ...view, graph, node };
  }
  const buttons = (container: HTMLElement) => [...container.querySelectorAll('.image-viewer button')].map((b) => b.textContent);
  const pressed = (container: HTMLElement) => [...container.querySelectorAll('[aria-pressed="true"]')].map((b) => b.textContent);

  it('mounts one canvas with the channel, layer and range controls, and remembers a choice', async () => {
    const color = maker().make(64, 32, 'rgba16float', 2);
    const { container, unmount } = await shown('layers', { color: ['texture', color] });
    expect(container.querySelectorAll('canvas')).toHaveLength(1);
    expect(buttons(container)).toEqual(['Fit', '1:1', 'RGB', 'R', 'G', 'B', 'A', 'Auto', '0 to 1']);
    expect([...container.querySelectorAll('select option')].map((o) => o.textContent)).toEqual(['Layer 1 of 2', 'Layer 2 of 2']);
    expect(pressed(container)).toEqual(['RGB', '0 to 1']);
    for (const text of ['G', 'Auto']) [...container.querySelectorAll<HTMLElement>('.image-viewer button')].find((b) => b.textContent === text)!.click();
    expect(pressed(container)).toEqual(['G', 'Auto']);
    unmount();
    const again = await shown('layers', { color: ['texture', color] });
    expect(pressed(again.container)).toEqual(['G', 'Auto']);
  });

  it('offers a single channel no channel picker', async () => {
    const { container } = await shown('height', { height: ['texture', maker().make(64, 32, 'r32float')] });
    expect(buttons(container)).toEqual(['Fit', '1:1', 'Auto', '0 to 1']);
    expect(pressed(container)).toEqual(['Auto']);
  });

  it.each([['missing', undefined], ['one pixel', maker().make(1, 1)]])('says so for a %s texture', async (name, value) => {
    const { container } = await shown(name, { color: ['texture', value] });
    expect(container.querySelector('.empty-viewer')?.textContent).toBe('This stage made nothing for the current settings');
    expect(container.querySelector('canvas')).toBeNull();
  });

  it('leaves no canvas behind on a node with another kind of output', async () => {
    const { container, graph, rerender } = await shown('texture', { color: ['texture', maker().make(64, 32)] });
    const other = new Node('other', 'project.Other', graph);
    other.setFunction((n: any) => n.out('data', 'param', { type: 'object' }).setValue({ count: 3 }));
    graph.addElement(other);
    await graph.execute(other);
    await rerender({ graph, selectedNode: other });
    await settle();
    expect(container.querySelector('canvas')).toBeNull();
    expect(container.querySelector('.typed-viewer')?.textContent).toContain('count');
  });

  it('is described, never serialised, where a value is shown as text', () => {
    const handle = maker().make(512, 512, 'rgba16float', 2);
    for (const type of ['texture', 'any'])
      expect(render(CoreValue, { props: { type, value: handle, readOnly: true } }).container.textContent).toContain('512 x 512, rgba16float, 2 layers');
  });
});
