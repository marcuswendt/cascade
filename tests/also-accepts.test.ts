/** `alsoAccepts` on a vec3 input, and the Transform node that uses it in 2D and 3D. */
import { canConnectTypes, validateNodeDefinition, widenToVec3 } from '@cascade/contracts';
import { boxGeometry, rectangleGeometry } from '@cascade/runtime';
import { describe, expect, it } from 'vitest';

import { applyParameterChange, parameterSlot } from '../packages/runtime/src/edit/parameters';
import { transformDefinition } from '../packages/runtime/src/builtins/geo/definitions';
import { executeTransform } from '../packages/runtime/src/builtins/geo/transformExecute';

const define = (input: object, section = 'inputs') => validateNodeDefinition({
  apiVersion: 1, runsOn: 'portable', [section]: { a: { ...(section === 'inputs' ? { kind: 'data' } : {}), default: [0, 0, 0], ...input } },
} as never) as unknown;
const problems = (input: object, section?: string) => JSON.stringify(define(input, section));

describe('alsoAccepts', () => {
  it('opens one port and no other', () => {
    expect(canConnectTypes('vec2', 'vec3')).toBe(false);
    expect(canConnectTypes('float', 'vec3')).toBe(false);
    expect(canConnectTypes('vec2i', 'vec3', ['vec2'])).toBe(true);
    expect(canConnectTypes('int', 'vec3', ['float'])).toBe(true);
    expect(canConnectTypes('float', 'vec3', ['vec2'])).toBe(false);
  });
  it('is refused off a single vec3 input', () => {
    expect(problems({ type: 'vec3', alsoAccepts: ['vec2'] })).not.toContain('also-accepts');
    expect(problems({ type: 'vec4', alsoAccepts: ['vec2'], default: [0, 0, 0, 0] })).toContain('invalid-also-accepts');
    expect(problems({ type: 'vec3', alsoAccepts: ['string'] })).toContain('invalid-also-accepts');
    expect(problems({ type: 'vec3', alsoAccepts: ['vec2'] }, 'props')).toContain('unknown-field');
  });
  it('widens from the default', () => {
    expect(widenToVec3([4, 2], [1, 1, 1])).toEqual([4, 2, 1]);
    expect(widenToVec3(45, [0, 0, 0])).toEqual([0, 0, 45]);
  });
  it('stores typed text as it was meant', () => {
    const set = (name: string, value: string) => {
      const node = { id: 't', module: 'cascade.geo.Transform' } as never;
      return applyParameterChange(node, name, parameterSlot(transformDefinition, name) as never, { value, fromText: true }).after;
    };
    expect(set('rotate', '45')).toBe(45);
    expect(set('rotate', '10,20,30')).toEqual([10, 20, 30]);
    expect(set('scale', '4,2')).toEqual([4, 2]);
    expect(() => set('scale', '4')).toThrow('3 numbers');
    expect(() => set('rotate', '4,2')).toThrow('3 numbers');
  });
});

describe('Transform', () => {
  const run = (geometry: unknown, inputs: object, rotateOrder = 'xyz') => {
    let result: any;
    executeTransform({
      inputs: { geometry, translate: [0, 0, 0], rotate: [0, 0, 0], scale: [1, 1, 1], uniformScale: 1, pivot: [0, 0, 0], ...inputs },
      props: { rotateOrder }, outputs: { geometry: { set: (value: unknown) => { result = value; } } },
    } as never);
    return result;
  };
  const P = (geometry: any) => Array.from(geometry.point.P.data as Float64Array);

  it('keeps 2D geometry 2D in the plane, and widens it out of the plane', () => {
    const flat = rectangleGeometry();
    const turned = run(flat, { rotate: [0, 0, 30], translate: [1, 2, 0], uniformScale: 2 }, 'zyx');
    expect(turned.point.P.size).toBe(2);
    expect(P(turned)).toEqual(P(run(flat, { rotate: 30, translate: [1, 2], scale: [2, 2] })));
    for (const inputs of [{ rotate: [90, 0, 0] }, { rotate: [0, 5, 0] }, { translate: [0, 0, 1] }, { pivot: [0, 0, 1], scale: [1, 1, 3] }])
      expect(run(flat, inputs).point.P.size).toBe(3);
  });
  it('mixes an old value with a new one', () => {
    const box = boxGeometry();
    expect(P(run(box, { translate: [1, 2], rotate: [90, 0, 0], scale: [3, 1] })))
      .toEqual(P(run(box, { translate: [1, 2, 0], rotate: [90, 0, 0], scale: [3, 1, 1] })));
  });
  it('rewinds a 3D mirror, and leaves an old 2D one as it was', () => {
    const box = boxGeometry();
    const winding = (geometry: any) => Array.from(geometry.topology.vertexPoints);
    expect(winding(run(box, { scale: [-1, 1] }))).toEqual(winding(box));
    expect(winding(run(box, { scale: [-1, 1, 1], translate: [0, 0, 1] }))).not.toEqual(winding(box));
  });
});
