import { describe, expect, it } from 'vitest';
import { attributeDefault, defaultArray } from '../packages/runtime/src/geometry/attributes';
import { fillAttribute } from '../packages/runtime/src/geometry/attributeFill';
import { mergeGeometry } from '../packages/runtime/src/geometry/merge';
import { cube } from './fixtures/viewport-gpu-shapes';

describe('what an element holds of an attribute it was not given', () => {
  it('is 1 for rough and 0 for the rest, through Merge and a partly set Attribute', () => {
    expect([attributeDefault('rough'), attributeDefault('metallic')]).toEqual([1, 0]);
    expect([...defaultArray('rough', 'f32', 2)]).toEqual([1, 1]);
    const box = cube();
    const n = box.primitiveCount;
    const made = ['rough', 'metallic'].reduce((one, name) => fillAttribute(one, { level: 'primitive', name, type: 'float' }, () => 0.25), box);
    const merged = mergeGeometry(box, made);
    expect([merged.primitive.rough!.data[0], merged.primitive.rough!.data[n], merged.primitive.metallic!.data[0]]).toEqual([1, 0.25, 0]);
    const part = fillAttribute(box, { level: 'primitive', name: 'rough', type: 'float', group: '0' }, () => 0.25);
    expect([...part.primitive.rough!.data].slice(0, 2)).toEqual([0.25, 1]);
  });
});
