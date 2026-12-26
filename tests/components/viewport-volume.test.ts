// @vitest-environment jsdom
import { render } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import { createGeometry, createVolume, PRIMITIVE_KINDS } from '../../packages/contracts/src/index';
import SceneViewport from '@/editor/viewport/SceneViewport.svelte';

class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as Record<string, unknown>).ResizeObserver ??= StubResizeObserver;
vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);

/** A volume, with a line beside it when `line` is set. */
function geometry(line: boolean) {
  const kinds = line ? ['volume', 'poly'] as const : ['volume'] as const;
  return createGeometry({
    pointCount: line ? 2 : 0,
    point: { P: { storage: 'f32', size: 3, data: Float32Array.from(line ? [0, 0, 0, 1, 1, 0] : []) } },
    topology: {
      vertexPoints: Int32Array.from(line ? [0, 1] : []),
      offsets: Int32Array.from(line ? [0, 0, 2] : [0, 0]),
      kinds: Uint8Array.from(kinds, (kind) => PRIMITIVE_KINDS.indexOf(kind)),
      closed: new Uint8Array(kinds.length),
    },
    volumes: [createVolume({ name: 'smoke', class: 'density', size: [2, 3, 4], origin: [0, 0, 0], voxelSize: 1, data: new Float32Array(24) })],
  });
}

const show = (value: unknown) => render(SceneViewport, { props: { value } as never }).container;

describe('the 3D view and a volume', () => {
  it('names a lone volume and says it is not drawn, instead of looking empty', () => {
    const text = show(geometry(false)).querySelector('.undrawn')?.textContent;
    expect(text).toContain('smoke 2×3×4');
    expect(text).toContain('Volumes are not drawn yet');
  });

  it('keeps the view clear when there is something else to see, and notes the volume beside the count', () => {
    const view = show(geometry(true));
    expect(view.querySelector('.undrawn')).toBeNull();
    expect(view.querySelector('.hud')?.textContent).toContain('volume smoke 2×3×4, not drawn yet');
  });
});
