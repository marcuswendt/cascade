// @vitest-environment jsdom
/** A node definition's \`shape\` and \`icon\` as Studio draws them. */
import { cleanup, render, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, it } from 'vitest';
import { NODE_SHAPES, validateNodeDefinition } from '@cascade/contracts';
import { Graph } from '@/nodes/Graph';
import { Node } from '@/nodes/Node';
import { registerNodeMetadata } from '@/utils/nodeTypeUtils';
import { iconByModule, shapeByModule } from '@/editor/stores/executionLocus';
import Icon from '@/editor/Icon.svelte';
import '@/editor/canvasHost';
import NodeUI from '@cascade/canvas/NodeUI.svelte';

afterEach(() => {
  cleanup();
  iconByModule.set({});
  shapeByModule.set({});
});

const definition = (extra: object) => ({ apiVersion: 1, runsOn: 'portable', inputs: {}, outputs: {}, props: {}, ...extra });

function draw(type: string, color?: string) {
  const node = new Node('n1', type, new Graph());
  if (type.startsWith('project.')) (node as any).modulePath = type;
  if (color) node.color = color;
  return render(NodeUI, { props: { node } }).container.querySelector('.body') as HTMLElement;
}

describe('shape in the definition contract', () => {
  it('accepts every listed shape and no shape', () => {
    for (const shape of [undefined, ...NODE_SHAPES])
      expect(validateNodeDefinition(definition(shape ? { shape } : {})), String(shape)).toEqual([]);
  });

  it('names the accepted shapes when it refuses one', () => {
    const result = validateNodeDefinition(definition({ shape: 'star' }));
    expect(JSON.stringify(result)).toContain('shape must be one of box, pill, dome, cup, leaf');
  });
});

describe('shape on the canvas', () => {
  it('draws the plain box when nothing is declared', () => {
    expect(draw('project.plain').classList.contains('shape-box')).toBe(true);
  });

  it('draws a project node with its declared shape and keeps its tint', () => {
    shapeByModule.set({ watcher: 'pill' });
    const body = draw('project.watcher', '#d97706');
    expect(body.classList.contains('shape-pill')).toBe(true);
    expect(body.classList.contains('tinted')).toBe(true);
    expect(body.querySelectorAll('button')).toHaveLength(2);
  });

  it('draws a built-in with the shape its definition registered', () => {
    registerNodeMetadata({ type: 'cascade.test.Shaped', name: 'Shaped', shape: 'leaf' });
    expect(draw('cascade.test.Shaped').classList.contains('shape-leaf')).toBe(true);
  });
});

describe('node icons outside first paint', () => {
  const svg = async (name: string) => {
    const { container } = render(Icon, { props: { name } });
    // Held transparent until the lazy set has loaded.
    await waitFor(() => expect(container.querySelector('svg')?.getAttribute('stroke')).not.toBe('transparent'));
    return container.querySelector('svg')!.innerHTML;
  };

  it('draws each named icon, and the cog for an unknown name', async () => {
    const cog = await svg('Settings');
    const names = ['Bell', 'Database', 'File', 'Cloud', 'Heart', 'Restart', 'Question'];
    const drawn = [];
    for (const name of names) drawn.push(await svg(name));
    expect(drawn).not.toContain(cog);
    expect(new Set(drawn).size).toBe(names.length);
    expect(await svg('RotateCcw')).toBe(await svg('Restart'));
    expect(await svg('CircleHelp')).toBe(await svg('Question'));
    expect(await svg('NoSuchIcon')).toBe(cog);
  });
});
