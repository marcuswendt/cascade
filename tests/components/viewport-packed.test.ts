// @vitest-environment jsdom
import { render } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import { createVolume } from '../../packages/contracts/src/index';
import SceneViewport from '@/editor/viewport/SceneViewport.svelte';
import { packedGeometry } from '../packed-fixture';

class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as Record<string, unknown>).ResizeObserver ??= StubResizeObserver;
vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);

const show = (value: unknown) => render(SceneViewport, { props: { value } as never }).container;
const smoke = () => createVolume({ name: 'smoke', class: 'density', size: [2, 3, 4], origin: [0, 0, 0], voxelSize: 1, data: new Float32Array(24) });

describe('the 3D view and packed copies', () => {
  it('names copies that stand alone, says they are not drawn and what the dots are', () => {
    const view = show(packedGeometry());
    const text = view.querySelector('.undrawn')?.textContent;
    expect(text).toContain('3 packed copies of 1 shape');
    expect(text).toContain('Packed copies are not drawn yet; a dot marks each place.');
    expect(view.querySelector('.hud')?.textContent).not.toContain('packed');
  });

  it('puts the message below the dots, so it cannot cover a single one', () => {
    expect(show(packedGeometry()).querySelector('.undrawn')?.classList).toContain('below');
  });

  it('keeps the view clear beside ordinary geometry and notes the copies in the corner', () => {
    const view = show(packedGeometry({ line: true }));
    expect(view.querySelector('.undrawn')).toBeNull();
    expect(view.querySelector('.hud')?.textContent).toContain('3 packed copies of 1 shape, not drawn yet; a dot marks each place');
  });

  it('names both when there are only copies and a volume', () => {
    const text = show(packedGeometry({ volumes: [smoke()] })).querySelector('.undrawn')?.textContent;
    expect(text).toContain('smoke 2×3×4');
    expect(text).toContain('3 packed copies of 1 shape');
  });
});
