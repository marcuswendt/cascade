import { describe, expect, it } from 'vitest';
import { createGeometry, createVolume, PRIMITIVE_KINDS } from '../packages/contracts/src/index';
import { valueFingerprint } from '@/editor/viewerKeys';
import { geometryFacts, geometryPresentation } from '@/editor/components/typePresentation';
import { coreGeometryView } from '@/utils/geometryView';

const data = new Float32Array(24);

/** A volume, and a line beside it when `line` is set. */
function geometry({ line = false, origin = [0, 0, 0] as [number, number, number], samples = data } = {}) {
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
    volumes: [createVolume({ name: 'smoke', class: 'density', size: [2, 3, 4], origin, voxelSize: 1, data: samples })],
  });
}

describe('Studio and geometry holding a volume', () => {
  it('keeps the other primitives and names the volume with its size', () => {
    const view = coreGeometryView(geometry({ line: true }))!;
    expect(view.paths).toEqual([[[0, 0], [1, 1]]]);
    expect(view.summary).toBe('2 points · 2 primitives · volume smoke 2×3×4');
    expect(geometryFacts(geometry())).toContain('volumes: smoke 2×3×4');
  });

  it('says a lone volume is not drawn rather than that there is nothing', () => {
    const shown = geometryPresentation(geometry(), 'geometry');
    expect(shown.countLabel).toContain('volume smoke 2×3×4');
    expect(shown.emptyLabel).toBe('Volumes are not drawn yet');
  });

  it('changes the key when the volume moves or has other samples', () => {
    const key = valueFingerprint(geometry());
    expect(valueFingerprint(geometry())).toBe(key);
    expect(valueFingerprint(geometry({ origin: [1, 0, 0] }))).not.toBe(key);
    expect(valueFingerprint(geometry({ samples: new Float32Array(24) }))).not.toBe(key);
  });
});
