/** Attribute, AttributePromote, AttributeTransfer and Resample, each cooked through its registration. */
import { describe, expect, it } from 'vitest';
import type { Attribute, Geometry } from '../packages/contracts/src/index.js';
import { geoNodeRegistration } from '../packages/runtime/src/builtins/geo/index.js';
import {
  boxGeometry, circleGeometry, createStringAttribute, cubicSegment, GeometryBuilder, getPosition, gridGeometry, groupIndices, mergeGeometries,
  nearestSearch, primitiveLength, readAttribute, setAttribute, setDetail, setGroup,
} from '../packages/runtime/src/geometry/index.js';

type Values = Record<string, unknown>;
async function cook(name: string, geometry: Geometry | undefined, values: Values = {}): Promise<Geometry> {
  const { definition, loadExecute } = geoNodeRegistration(`cascade.geo.${name}`)!;
  const defaults = (ports: object = {}) =>
    Object.fromEntries(Object.entries(ports).map(([key, port]) => [key, values[key] ?? (port as { default?: unknown }).default]));
  for (const key of Object.keys(values)) expect({ ...definition.inputs, ...definition.props }).toHaveProperty(key);
  let result: Geometry | undefined;
  const execute = await loadExecute('server');
  await execute({
    inputs: { ...defaults(definition.inputs), geometry },
    props: defaults(definition.props),
    outputs: { geometry: { set: (value: Geometry) => { result = value; } } },
  } as never);
  return result!;
}
type Level = 'point' | 'vertex' | 'primitive';
const all = (geometry: Geometry, level: Level, name: string): unknown[] => {
  const attribute = geometry[level][name]!;
  return Array.from({ length: attribute.data.length / attribute.size }, (_, i) => readAttribute(attribute, i));
};
const floats = (...values: number[]): Attribute => ({ storage: 'f64', size: 1, data: Float64Array.from(values) });
const cloud = (...places: number[][]): Geometry => {
  const builder = new GeometryBuilder({ positionSize: 3 });
  builder.addPoints(places.flat());
  return builder.build();
};
const chain = (places: number[][], options: { closed?: boolean; kind?: 'poly' | 'bezier' } = {}): Geometry => {
  const builder = new GeometryBuilder({ positionSize: places[0]!.length as 2 | 3 });
  builder.addPolygon(places.flat(), options);
  return builder.build();
};
const places = (geometry: Geometry): number[][] => Array.from({ length: geometry.pointCount }, (_, i) => getPosition(geometry, i));
const close = (actual: number[], expected: number[], digits = 9): void => {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((value, i) => expect(value).toBeCloseTo(expected[i]!, digits));
};
/** 3 x 3 points, four quads, on ZX. */
const sheet = gridGeometry({ size: [2, 2], rows: 3, columns: 3 });
const counts = { point: 9, vertex: 16, primitive: 4 } as const;

describe('Attribute', () => {
  const set = (values: Values, geometry: Geometry | undefined = sheet) => cook('Attribute', geometry, { attributeName: 'a', ...values });

  it('sets every type on every class', async () => {
    const types = {
      float: [2.7, 'f64'], integer: [2, 'i32'], vector2: [[1, 2], 'f64'], vector: [[1, 2, 3], 'f64'], vector4: [[1, 2, 3, 4], 'f64'], string: ['leaf', 'string'],
    } as const;
    for (const [attributeType, [expected, storage]] of Object.entries(types))
      for (const attributeClass of ['point', 'vertex', 'primitive', 'detail'] as const) {
        const result = await set({ attributeType, attributeClass, value: 2.7, vector: [1, 2, 3, 4], text: 'leaf' });
        if (attributeClass === 'detail') expect(result.detail.a).toEqual(expected);
        else {
          expect(result[attributeClass].a!.storage).toBe(storage);
          expect(all(result, attributeClass, 'a')).toEqual(Array(counts[attributeClass]).fill(expected));
        }
      }
  });

  it('changes only the group, chosen by primitive for vertices', async () => {
    const has = await set({ value: 1.5 });
    expect(all(await set({ value: 9, group: '0-1' }, has), 'point', 'a')).toEqual([9, 9, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5]);
    // A whole number written to part of a float attribute leaves the other fractions alone.
    expect(all(await set({ value: 9.9, group: '0', attributeType: 'integer' }, has), 'point', 'a')).toEqual([9, ...Array(8).fill(1.5)]);
    expect(all(await set({ value: 1, group: '3', attributeClass: 'primitive' }), 'primitive', 'a')).toEqual([0, 0, 0, 1]);
    expect(all(await set({ value: 1, group: '1', attributeClass: 'vertex' }), 'vertex', 'a')).toEqual(Array.from({ length: 16 }, (_, i) => Number(i >= 4 && i < 8)));
    expect(all(await set({ text: 'x', group: '1', attributeClass: 'primitive', attributeType: 'string' }), 'primitive', 'a')).toEqual(['', 'x', '', '']);
    await expect(set({ group: '0', attributeClass: 'detail' })).rejects.toThrow('geometry/group-level');
    await expect(set({ group: '0', attributeType: 'vector' }, has)).rejects.toThrow('geometry/attribute-size');
  });

  it('adds and multiplies, and leaves its input and the rest alone', async () => {
    const has = setGroup(await set({ value: 3 }), 'primitive', 'g', [1]);
    const added = await set({ value: 2, operation: 'add', group: '0' }, has);
    expect(all(added, 'point', 'a')).toEqual([5, ...Array(8).fill(3)]);
    expect(all(await set({ value: 2, operation: 'multiply' }, has), 'point', 'a')).toEqual(Array(9).fill(6));
    expect(all(has, 'point', 'a')).toEqual(Array(9).fill(3));
    expect(added.point.P).toBe(has.point.P);
    expect(groupIndices(added.primitiveGroups.g!)).toEqual([1]);
    const lifted = await cook('Attribute', sheet, { attributeName: 'P', attributeType: 'vector', vector: [0, 5, 0, 0], operation: 'add' });
    expect(places(lifted).every((place) => place[1] === 5)).toBe(true);
    expect((await set({ attributeClass: 'detail', value: 4, operation: 'multiply' }, setDetail(sheet, 'a', 3))).detail.a).toBe(12);
    await expect(set({ operation: 'add' })).rejects.toThrow('geometry/missing-attribute');
    await expect(set({ operation: 'add', attributeType: 'string' }, has)).rejects.toThrow('can only be set');
  });

  it('makes the same noise every time, within its range', async () => {
    const field = gridGeometry({ size: [9, 9], rows: 20, columns: 20 });
    const noise = async (values: Values = {}) => all(await set({ setBy: 'noise', octaves: 3, ...values }, field), 'point', 'a') as number[];
    const first = await noise();
    expect(await noise()).toEqual(first);
    expect(await noise({ seed: 1 })).not.toEqual(first);
    expect(await noise({ offset: [0.5, 0, 0] })).not.toEqual(first);
    expect(await noise({ elementSize: [3, 3, 3] })).not.toEqual(first);
    expect(Math.min(...first)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...first)).toBeLessThanOrEqual(1);
    expect(new Set(first).size).toBeGreaterThan(200);
    close(await noise({ amplitude: 2, centered: true }), first.map((value) => value * 4 - 2));
    const colour = all(await set({ setBy: 'noise', attributeType: 'vector', attributeClass: 'primitive' }, field), 'primitive', 'a') as number[][];
    expect(colour.some(([x, y, z]) => x !== y && y !== z)).toBe(true);
    await expect(noise({ elementSize: [1, 0, 1] })).rejects.toThrow('geometry/noise-size');
    await expect(noise({ attributeType: 'string' })).rejects.toThrow('geometry/attribute-type');
  });

  it('evaluates an expression for each element', async () => {
    const by = (expression: string, values: Values = {}, geometry = sheet) => set({ setBy: 'expression', expression, ...values }, geometry);
    expect(all(await by('@ptnum * value + @numpt', { value: 2 }), 'point', 'a')).toEqual([9, 11, 13, 15, 17, 19, 21, 23, 25]);
    expect(all(await by('@P.x * 10'), 'point', 'a')).toEqual(places(sheet).map(([x]) => x! * 10));
    expect(all(await by('[@P.x, vector[1], sin(0)]', { attributeType: 'vector', vector: [0, 7, 0, 0] }), 'point', 'a')).toEqual(places(sheet).map(([x]) => [x, 7, 0]));
    expect(all(await by('@elemnum', { attributeType: 'vector2', attributeClass: 'primitive' }), 'primitive', 'a')).toEqual([[0, 0], [1, 1], [2, 2], [3, 3]]);
    expect(all(await by('"leaf_@P" + @primnum', { attributeType: 'string', attributeClass: 'primitive' }), 'primitive', 'a')).toEqual([0, 1, 2, 3].map((i) => `leaf_@P${i}`));
    const mixed = setDetail(setAttribute(sheet, 'primitive', 'id', floats(5, 6, 7, 8)), 'k', 100);
    expect(all(await by('@id + @k + @ptnum * 0', { attributeClass: 'vertex' }, mixed), 'vertex', 'a')).toEqual([5, 6, 7, 8].flatMap((id) => Array(4).fill(id + 100)));
    expect((await by('@numprim > 3', { attributeClass: 'detail' })).detail.a).toBe(1);
  });

  it('says what is wrong with an expression or a name', async () => {
    const by = (expression: string, values: Values = {}) => set({ setBy: 'expression', expression, ...values }, setAttribute(sheet, 'primitive', 'id', floats(1, 2, 3, 4)));
    await expect(by('@id')).rejects.toThrow('it is on primitive, promote it first');
    await expect(by('@nothing')).rejects.toThrow('geometry/missing-attribute');
    await expect(by('@id.y', { attributeClass: 'primitive' })).rejects.toThrow('has 1 component');
    await expect(by('1 +')).rejects.toThrow('geometry/expression');
    await expect(by('missing * 2')).rejects.toThrow('at element 0');
    await expect(by('')).rejects.toThrow('geometry/expression');
    await expect(by('sin($T)')).rejects.toThrow('put it on Value');
    await expect(by('1 / 0')).rejects.toThrow('not a finite number');
    await expect(by('"a"')).rejects.toThrow('the text "a"');
    await expect(by('[1, 2]', { attributeType: 'vector' })).rejects.toThrow('2 numbers for a size of 3');
    await expect(set({ attributeName: 'my name' })).rejects.toThrow('geometry/attribute-name');
  });
});

describe('AttributePromote', () => {
  const ids = setAttribute(sheet, 'primitive', 'id', floats(1, 4, 4, 9));
  const promote = (geometry: Geometry | undefined, values: Values) => cook('AttributePromote', geometry, values);

  it('reduces many values to one by each method', async () => {
    const expected = { mean: 4.5, median: 4, mode: 4, min: 1, max: 9, sum: 18, first: 1, last: 9 };
    for (const [method, value] of Object.entries(expected))
      expect((await promote(ids, { attributes: 'id', originalClass: 'primitive', newClass: 'detail', method })).detail.id).toBe(value);
  });

  it('moves between every pair of classes', async () => {
    const classes = ['point', 'vertex', 'primitive', 'detail'] as const;
    for (const originalClass of classes)
      for (const newClass of classes) {
        const has = await cook('Attribute', sheet, { attributeName: 'a', attributeClass: originalClass, value: 3 });
        const result = await promote(has, { attributes: 'a', originalClass, newClass });
        if (newClass === 'detail') expect(result.detail.a).toBe(3);
        else expect(all(result, newClass, 'a')).toEqual(Array(counts[newClass]).fill(3));
        if (originalClass !== newClass) expect(result[originalClass]).not.toHaveProperty('a');
      }
    // The middle point averages its four faces; a corner has one.
    const points = all(await promote(ids, { attributes: 'id', originalClass: 'primitive', newClass: 'point' }), 'point', 'id') as number[];
    expect(points[4]).toBe(4.5);
    expect([...points].sort((a, b) => a - b)[0]).toBe(1);
  });

  it('takes text by first, last and most common, and refuses its mean', async () => {
    const named = setAttribute(sheet, 'primitive', 'name', createStringAttribute(['a', 'b', 'b', 'c']));
    const values = { attributes: 'name', originalClass: 'primitive', newClass: 'detail' };
    expect((await promote(named, { ...values, method: 'first' })).detail.name).toBe('a');
    expect((await promote(named, { ...values, method: 'last' })).detail.name).toBe('c');
    expect((await promote(named, { ...values, method: 'mode' })).detail.name).toBe('b');
    await expect(promote(named, values)).rejects.toThrow('geometry/string-reduction');
  });

  it('never deletes P, renames, and matches several names', async () => {
    const centres = await promote(sheet, { attributes: 'P', newName: 'centre' });
    expect(centres.point.P).toBe(sheet.point.P);
    expect((all(centres, 'primitive', 'centre') as number[][]).map((c) => c.map(Math.abs))).toEqual(Array(4).fill([0.5, 0, 0.5]));
    const two = setAttribute(setAttribute(sheet, 'point', 'u1', floats(...Array(9).fill(1))), 'point', 'u2', floats(...Array(9).fill(2)));
    const both = await promote(two, { attributes: '*', deleteOriginal: false });
    expect(Object.keys(both.primitive).filter((name) => name !== 'N')).toEqual(['u1', 'u2']);
    expect(both.point.u1).toBe(two.point.u1);
    expect(Object.keys((await promote(two, { attributes: 'u* ^u2' })).point)).not.toContain('u1');
    expect(Object.keys((await promote(two, { attributes: 'u1', newClass: 'point', newName: 'v1' })).point)).toEqual(expect.arrayContaining(['v1', 'u2']));
    await expect(promote(two, { attributes: 'u1 u2', newName: 'v' })).rejects.toThrow('geometry/promote-name');
    await expect(promote(ids, { attributes: 'id' })).rejects.toThrow('it is on primitive');
  });

  it('reduces a large mesh to detail', async () => {
    const large = gridGeometry({ size: [1, 1], rows: 400, columns: 400 });
    const top = await promote(large, { attributes: 'P', newClass: 'detail', newName: 'top', method: 'max' });
    expect(top.detail.top).toEqual([0.5, 0, 0.5]);
  });
});

/** A repeatable stream of numbers from 0 to 1. */
const stream = (seed: number) => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

describe('AttributeTransfer', () => {
  const source = setAttribute(setAttribute(cloud([0, 0, 0], [10, 0, 0]), 'point', 'heat', floats(1, 3)), 'point', 'name', createStringAttribute(['l', 'r']));
  const target = setAttribute(cloud([1, 0, 0], [4, 0, 0], [9, 0, 0]), 'point', 'heat', floats(-1, -1, -1));
  const transfer = (values: Values = {}, geometry = target) => cook('AttributeTransfer', geometry, { source, ...values });

  it('takes from the nearest, and P only when named', async () => {
    const result = await transfer();
    expect(all(result, 'point', 'heat')).toEqual([1, 1, 3]);
    expect(all(result, 'point', 'name')).toEqual(['l', 'l', 'r']);
    expect(result.point.P).toBe(target.point.P);
    expect(places(await transfer({ attributes: 'P' }))).toEqual([[0, 0, 0], [0, 0, 0], [10, 0, 0]]);
    await expect(transfer({ attributes: 'cold' })).rejects.toThrow('geometry/missing-attribute');
  });

  it('stops at the distance and fades over the blend width', async () => {
    const limit = { limitDistance: true, distance: 1 };
    const cut = await transfer(limit);
    expect(all(cut, 'point', 'heat')).toEqual([1, -1, 3]);
    expect(all(cut, 'point', 'name')).toEqual(['l', '', 'r']);
    // Point 1 is 4 away: three quarters of the way through a width of 4.
    expect(all(await transfer({ ...limit, blendWidth: 4 }), 'point', 'heat')).toEqual([1, 0.25 * 1 + 0.75 * -1, 3]);
    // A distance whose square rounds up must not divide by a blend width of zero.
    for (let step = 1; step < 400; step += 1) {
      const distance = step * 0.1;
      const near = await cook('AttributeTransfer', cloud([distance, 0, 0], [0, distance * (1 + 2 ** -52), 0]), { source: setAttribute(cloud([0, 0, 0]), 'point', 'h', floats(1)), limitDistance: true, distance });
      for (const value of all(near, 'point', 'h')) expect([0, 1]).toContain(value);
      expect(all(near, 'point', 'h')[0]).toBe(1);
    }
  });

  it('averages several samples, nearer ones more, but not whole numbers', async () => {
    const heat = all(await transfer({ samples: 2 }), 'point', 'heat') as number[];
    close(heat, [1 / 1, 1 / 16, 1 / 81].map((near, i) => { const far = [1 / 81, 1 / 36, 1][i]!; return (near * 1 + far * 3) / (near + far); }));
    const whole = setAttribute(source, 'point', 'id', { storage: 'i32', size: 1, data: Int32Array.of(4, 9) });
    expect(all(await transfer({ samples: 2, source: whole }), 'point', 'id')).toEqual([4, 4, 9]);
    const exact = await transfer({ samples: 2 }, cloud([10, 0, 0]));
    expect(all(exact, 'point', 'heat')).toEqual([3]);
  });

  it('respects both groups, and works on primitives', async () => {
    expect(all(await transfer({ group: '2' }), 'point', 'heat')).toEqual([-1, -1, 3]);
    expect(all(await transfer({ sourceGroup: '1' }), 'point', 'heat')).toEqual([3, 3, 3]);
    const ids = setGroup(setAttribute(sheet, 'primitive', 'id', floats(1, 2, 3, 4)), 'primitive', 'g', [2]);
    const other = await cook('AttributeTransfer', boxGeometry({ size: [0.1, 0.1, 0.1], center: [0.5, 0, 0.5] }), { source: ids, attributeClass: 'primitive', attributes: 'id' });
    const nearest = await cook('AttributePromote', sheet, { attributes: 'P', newName: 'c' });
    const index = (all(nearest, 'primitive', 'c') as number[][]).findIndex(([x, , z]) => x! > 0 && z! > 0);
    expect(all(other, 'primitive', 'id')).toEqual(Array(6).fill(index + 1));
    const kept = await cook('AttributeTransfer', ids, { source: ids, attributeClass: 'primitive' });
    expect(groupIndices(kept.primitiveGroups.g!)).toEqual([2]);
  });

  it('finds the same neighbours as a search of everything', () => {
    for (const [seed, steps] of [[7, 0], [11, 4], [13, 1]] as const) {
      const next = stream(seed);
      // Whole steps give many ties and coincident points.
      const place = () => (steps ? Math.round(next() * steps) : next());
      const positions = Float64Array.from({ length: 1800 }, place);
      const elements = Array.from({ length: 600 }, (_, i) => i).filter((i) => i % 3);
      const search = nearestSearch(positions, elements);
      for (let query = 0; query < 300; query += 1) {
        const at = [place(), place(), place()] as const;
        const limit = query % 2 ? 0.3 : Infinity;
        const brute = elements
          .map((element) => ({ element, distance: Math.hypot(...at.map((value, axis) => positions[element * 3 + axis]! - value)) }))
          .filter(({ distance }) => distance <= limit)
          .sort((a, b) => (Math.abs(a.distance - b.distance) < 1e-12 ? a.element - b.element : a.distance - b.distance))
          .slice(0, 5);
        const found = search(...at, 5, limit);
        expect(found.map(({ element }) => element)).toEqual(brute.map(({ element }) => element));
      }
    }
    expect(nearestSearch(new Float64Array(0), [])(0, 0, 0, 3)).toEqual([]);
  });
});

describe('Resample', () => {
  const resample = (geometry: Geometry | undefined, values: Values = {}) => cook('Resample', geometry, values);
  const corner = chain([[0, 0, 0], [3, 0, 0], [3, 1, 0]]);
  const square = chain([[0, 0], [2, 0], [2, 2], [0, 2]], { closed: true });

  it('spaces points evenly on open and closed polylines', async () => {
    const open = await resample(corner, { length: 0.5 });
    expect([open.pointCount, open.vertexCount]).toEqual([9, 9]);
    expect(getPosition(open, 0)).toEqual([0, 0, 0]);
    expect(getPosition(open, 8)).toEqual([3, 1, 0]);
    expect(primitiveLength(open, 0)).toBeCloseTo(4, 12);
    // 0.7 does not divide 4: six equal segments, not five and a remainder.
    expect((await resample(corner, { length: 0.7 })).pointCount).toBe(7);
    expect((await resample(corner, { method: 'segments', segments: 1 })).pointCount).toBe(2);
    const closed = await resample(square, { method: 'segments', segments: 8 });
    expect(places(closed)).toEqual([[0, 0], [1, 0], [2, 0], [2, 1], [2, 2], [1, 2], [0, 2], [0, 1]]);
    expect(closed.topology.closed[0]).toBe(1);
    expect((await resample(square, { length: 100 })).pointCount).toBe(3);
  });

  it('keeps corners by edge', async () => {
    const values = { byEdge: true, length: 0.7 };
    const open = places(await resample(corner, values));
    expect(open).toHaveLength(6);
    for (const place of places(corner)) expect(open).toContainEqual(place);
    // Decimals that a blend would round still come back exactly.
    const tenths = chain([[0.1, 0.7], [0.7, 0.1], [0.3, 0.9]], { closed: true });
    const closed = places(await resample(tenths, { method: 'segments', segments: 3, byEdge: true }));
    expect(closed).toHaveLength(9);
    for (const place of places(tenths)) expect(closed).toContainEqual(place);
    expect((await resample(chain([[0, 0], [1, 0]], { closed: true }), { method: 'segments', segments: 1, byEdge: true })).pointCount).toBeGreaterThanOrEqual(3);
  });

  it('follows a bezier along the curve', async () => {
    const circle = circleGeometry({ radius: [1, 1] });
    const round = await resample(circle, { method: 'segments', segments: 100 });
    expect([round.pointCount, round.topology.kinds[0], round.topology.closed[0]]).toEqual([100, 0, 1]);
    const steps = places(round).map((place, i, list) => Math.hypot(...place.map((value, axis) => list[(i + 1) % 100]![axis]! - value)));
    // Equal steps along the arc; the chords of a cubic circle differ by its 0.03 % error.
    expect(Math.max(...steps) / Math.min(...steps)).toBeLessThan(1.002);
    expect(primitiveLength(round, 0)).toBeCloseTo(2 * Math.PI, 2);
    // A straight cubic whose handles sit on its anchors runs slow, fast, slow; the points must not.
    const line = await resample(chain([[0, 0, 0], [0, 0, 0], [8, 0, 0], [8, 0, 0]], { kind: 'bezier' }), { length: 1 });
    places(line).forEach((place, i) => close(place, [i, 0, 0]));
    const wave = chain([[0, 0], [1, 3], [2, -3], [3, 0], [4, 3], [5, 3], [6, 0]], { kind: 'bezier' });
    const byEdge = await resample(wave, { byEdge: true, method: 'segments', segments: 4 });
    expect(byEdge.pointCount).toBe(9);
    expect([getPosition(byEdge, 0), getPosition(byEdge, 4), getPosition(byEdge, 8)]).toEqual([[0, 0], [3, 0], [6, 0]]);
  });

  it('measures a cubic as closely as a fine subdivision does', () => {
    const data = [0, 0, 1, 3, 4, -3, 3, 0];
    const curve = cubicSegment(data, 2, [0, 1, 2, 3]);
    const measure = (to: number) => {
      let total = 0;
      for (let i = 1; i <= 20000; i += 1) total += Math.hypot(...[0, 1].map((axis) => curve.at((i / 20000) * to, axis) - curve.at(((i - 1) / 20000) * to, axis)));
      return total;
    };
    expect(curve.length).toBeCloseTo(measure(1), 6);
    for (const fraction of [0.1, 0.37, 0.5, 0.93]) expect(measure(curve.parameter(fraction)) / curve.length).toBeCloseTo(fraction, 6);
  });

  it('blends attributes, and keeps groups, other primitives and loose points', async () => {
    const curve = chain([[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]], { kind: 'bezier' });
    let source = mergeGeometries([curve, chain([[0, 5, 0], [1, 5, 0]]), cloud([9, 9, 9])]);
    source = setAttribute(source, 'point', 'w', floats(0, 77, 77, 6, 1, 2, 3));
    source = setAttribute(source, 'point', 'tag', createStringAttribute(['a', 'h', 'h', 'b', 'c', 'c', 'd']));
    source = setAttribute(source, 'vertex', 'v', floats(0, 77, 77, 3, 8, 9));
    source = setAttribute(source, 'primitive', 'name', createStringAttribute(['curve', 'line']));
    source = setGroup(setGroup(source, 'point', 'end', [3, 5]), 'primitive', 'soft', [0]);
    const result = await resample(source, { method: 'segments', segments: 3, group: 'soft', curveU: 'u' });
    // Two carried points and the loose one come first, then the new ones.
    expect([result.pointCount, result.primitiveCount]).toEqual([7, 2]);
    close(all(result, 'point', 'w') as number[], [1, 2, 3, 0, 2, 4, 6]);
    expect(all(result, 'point', 'tag')).toEqual(['c', 'c', 'd', 'a', 'a', 'b', 'b']);
    close(all(result, 'vertex', 'v') as number[], [0, 1, 2, 3, 8, 9]);
    close(all(result, 'point', 'u') as number[], [0, 0, 0, 0, 1 / 3, 2 / 3, 1]);
    expect(groupIndices(result.pointGroups.end!)).toEqual([1, 5, 6]);
    expect(groupIndices(result.primitiveGroups.soft!)).toEqual([0]);
    expect(result.primitive.name).toBe(source.primitive.name);
    expect(getPosition(result, 2)).toEqual([9, 9, 9]);
    expect(Array.from(result.topology.kinds)).toEqual([0, 0]);
    // By edge, U still runs along the length: the corner is at 3 of 4.
    const u = all(await resample(corner, { method: 'segments', segments: 1, byEdge: true, curveU: 'u' }), 'point', 'u');
    expect(u).toEqual([0, 0.75, 1]);
  });

  it('refuses what it cannot make', async () => {
    await expect(resample(corner, { length: 0 })).rejects.toThrow('geometry/resample-options');
    await expect(resample(corner, { length: 1e-9 })).rejects.toThrow('geometry/resample-size');
    await expect(resample(corner, { method: 'segments', segments: 0 })).rejects.toThrow('geometry/resample-options');
    await expect(resample(corner, { group: 'nope' })).rejects.toThrow('geometry/group-missing');
    await expect(resample(corner, { curveU: 'P' })).rejects.toThrow('geometry/attribute-name');
  });
});

it('all four cook with nothing connected', async () => {
  const cases: [string, Values][] = [
    ['Attribute', {}],
    ['Attribute', { setBy: 'noise', operation: 'add', group: 'g' }],
    ['Attribute', { setBy: 'expression', expression: '@heat + @P.x', attributeClass: 'detail' }],
    ['AttributePromote', {}],
    ['AttributePromote', { attributes: 'heat', newClass: 'detail' }],
    ['AttributeTransfer', { attributes: 'heat', group: 'g', sourceGroup: 'h', limitDistance: true }],
    ['Resample', { group: 'g', curveU: 'u', byEdge: true }],
  ];
  for (const [name, values] of cases) expect((await cook(name, undefined, values)).pointCount).toBe(0);
  expect(await cook('AttributeTransfer', sheet)).toBe(sheet);
});
