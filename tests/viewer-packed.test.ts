import { describe, expect, it } from 'vitest';
import { valueFingerprint } from '@/editor/viewerKeys';
import { geometryFacts, geometryPresentation } from '@/editor/components/typePresentation';
import { Graph } from '@/nodes/Graph';
import { Node } from '@/nodes/Node';
import { valueFingerprint as inputFingerprint } from '@/nodes/inputFingerprint';
import { sameOutputValue } from '@/nodes/outputEquality';
import { coreGeometryView, packedLabel } from '@/utils/geometryView';
import { lineShape, nudged, packedGeometry } from './packed-fixture';

const LABEL = '3 packed copies of 1 shape';

describe('Studio and geometry holding packed copies', () => {
  it('shows a dot where each copy stands, keeps the other primitives and names the copies', () => {
    const view = coreGeometryView(packedGeometry({ line: true }))!;
    expect(view.points).toEqual([[0, 0], [1, 0], [2, 0]]);
    expect(view.paths).toEqual([[[5, 5], [6, 6]]]);
    expect(view.summary).toBe(`5 points · 4 primitives · ${LABEL}, a dot marks each place`);
    expect(geometryPresentation(packedGeometry(), 'geometry').countLabel).toContain(`${LABEL}, a dot marks each place`);
    expect(geometryFacts(packedGeometry())).toContain(LABEL);
  });

  it('counts a shape once however many geometries share it', () => {
    const shared = lineShape();
    const one = packedGeometry({ shapes: [shared], shape: [0] });
    expect(packedLabel([one])).toBe('1 packed copy of 1 shape');
    expect(packedLabel([one, packedGeometry({ shapes: [shared, lineShape(2)], shape: [0, 1] })])).toBe('3 packed copies of 2 shapes');
    expect(packedLabel([lineShape()])).toBe('');
  });

  it('changes the viewer key when only a shape, an index or one 3x3 changes', () => {
    const shapes = [lineShape(), lineShape(2)];
    const base = { shapes, shape: [0, 1, 0] };
    const key = valueFingerprint(packedGeometry(base));
    expect(valueFingerprint(packedGeometry(base))).toBe(key);
    expect(valueFingerprint(packedGeometry({ ...base, shapes: [shapes[0]!, lineShape(3)] }))).not.toBe(key);
    expect(valueFingerprint(packedGeometry({ ...base, shape: [0, 1, 1] }))).not.toBe(key);
    expect(valueFingerprint(packedGeometry({ ...base, transforms: nudged(3) }))).not.toBe(key);
  });

  it('reads every 3x3 of a very large set', () => {
    const shapes = [lineShape()];
    const shape = new Array<number>(30_000).fill(0);
    const still = packedGeometry({ shapes, shape });
    expect(valueFingerprint(packedGeometry({ shapes, shape, transforms: nudged(shape.length) }))).not.toBe(valueFingerprint(still));
  });
});

describe('caches and packed copies', () => {
  const variants = () => {
    const shapes = [lineShape(), lineShape(2)];
    const base = { shapes, shape: [0, 1, 0] };
    return {
      base: packedGeometry(base),
      again: packedGeometry(base),
      changed: [
        packedGeometry({ ...base, transforms: nudged(3) }),
        packedGeometry({ ...base, shape: [0, 1, 1] }),
        packedGeometry({ ...base, shapes: [shapes[0]!, lineShape(3)] }),
      ],
    };
  };

  it('gives another input fingerprint and counts as another output for every such change', () => {
    const { base, again, changed } = variants();
    expect(inputFingerprint(again)).toBe(inputFingerprint(base));
    for (const other of changed) {
      expect(inputFingerprint(other)).not.toBe(inputFingerprint(base));
      expect(sameOutputValue(base, other)).toBe(false);
    }
  });

  it('cooks what is downstream again when one 3x3 of the producer changed', async () => {
    const { base, changed } = variants();
    const graph = new Graph();
    let value = base;
    const producer = new Node('producer', 'test/producer', graph);
    const output = producer.out<unknown>('value');
    producer.setFunction(() => { output.setValue(value); });
    const consumer = new Node('consumer', 'test/consumer', graph);
    const input = consumer.in<unknown>('value', 0);
    const seen: unknown[] = [];
    consumer.setFunction(() => { seen.push(input.value); });
    graph.addElement(producer);
    graph.addElement(consumer);
    graph.connect(output, input);
    await graph.execute();
    for (const next of changed) {
      value = next;
      producer.markDirty();
      await graph.scheduler.flush();
      expect(seen[seen.length - 1]).toBe(next);
    }
  });
});
