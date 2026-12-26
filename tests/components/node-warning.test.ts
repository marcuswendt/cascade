// @vitest-environment jsdom
/** A type mismatch is shown on its node, quieter than an error. */
import { cleanup, render } from '@testing-library/svelte';
import { afterEach, describe, expect, it } from 'vitest';
import { Graph } from '@/nodes/Graph';
import { Node } from '@/nodes/Node';
import '@/editor/canvasHost';
import NodeUI from '@cascade/canvas/NodeUI.svelte';

afterEach(() => cleanup());

const draw = (warning: string | null) => {
  const node = new Node('n1', 'cascade.core.Null', new Graph());
  node.warning = warning;
  return render(NodeUI, { props: { node } }).container;
};

describe('a node with a type warning', () => {
  it('shows the warning on the node, and it is not an error', () => {
    const container = draw('Type mismatch: geometry into image');
    expect(container.querySelector('.warning-message')?.textContent).toBe('Type mismatch: geometry into image');
    expect(container.querySelector('.error-message')).toBeNull();
    expect(container.querySelector('.node')!.classList.contains('error')).toBe(false);
  });

  it('shows no warning line when there is none', () => {
    expect(draw(null).querySelector('.warning-message')).toBeNull();
  });
});
