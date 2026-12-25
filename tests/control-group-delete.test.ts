/** Group and Delete: what is selected, and that what is left is whole. */
import { describe, expect, it } from 'vitest';
import type { Geometry } from '../packages/contracts/src/index.js';
import { geoNodeRegistration } from '../packages/runtime/src/builtins/geo/index.js';
import {
  analyseMesh, booleanGeometry, boxGeometry, circleGeometry, createStringAttribute, gridGeometry, groupIndices, GeometryBuilder, mergeGeometries, readAttribute,
  rectangleGeometry, setAttribute, setGroup, sphereGeometry,
} from '../packages/runtime/src/geometry/index.js';
import { solidKernel } from '../src/nodes/geo/manifoldKernel.js';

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
const members = async (geometry: Geometry, values: Values): Promise<number[]> => {
  const result = await cook('Group', geometry, { groupName: 'g', ...values });
  return groupIndices((values.groupType === 'point' ? result.pointGroups : result.primitiveGroups).g!);
};
const cube = boxGeometry({ size: [2, 2, 2] });
/** 3 x 3 points, four quads, on ZX. */
const sheet = gridGeometry({ size: [2, 2], rows: 3, columns: 3 });
const named = setAttribute(sheet, 'primitive', 'name', createStringAttribute(['leaf_a', 'leaf_b', 'stem', '']));
const centreOf = (g: Geometry): number => Array.from({ length: 9 }, (_, i) => i).find((i) => [0, 1, 2].every((axis) => Math.abs((readAttribute(g.point.P!, i) as number[])[axis]!) < 1e-12))!;

describe('Group', () => {
  it('takes everything by default, and leaves the rest of the geometry alone', async () => {
    const result = await cook('Group', named);
    expect(groupIndices(result.primitiveGroups.group1!)).toEqual([0, 1, 2, 3]);
    expect(result.primitive.name).toBe(named.primitive.name);
    expect(result.topology).toBe(named.topology);
  });

  it('selects by attribute value and name pattern', async () => {
    expect(await members(named, { baseGroup: '@name=leaf*' })).toEqual([0, 1]);
    expect(await members(named, { baseGroup: '@name=leaf_?,stem' })).toEqual([0, 1, 2]);
    expect(await members(named, { baseGroup: '@name!=leaf*' })).toEqual([2, 3]);
    expect(await members(named, { baseGroup: '@name=""' })).toEqual([3]);
    expect(await members(cube, { baseGroup: '@P.y>0', groupType: 'point' })).toHaveLength(4);
    expect(await members(cube, { baseGroup: '@P.y>=1' })).toHaveLength(1);
    const ids = setAttribute(sheet, 'primitive', 'id', { storage: 'f32', size: 1, data: Float32Array.of(-2, 0.1, 5, 9) });
    expect(await members(ids, { baseGroup: '@id=0.1' })).toEqual([1]);
    expect(await members(ids, { baseGroup: '@id=-3--1,5-9' })).toEqual([0, 2, 3]);
    expect(await members(ids, { baseGroup: '@id<=0.1' })).toEqual([0, 1]);
  });

  it('reads numbers and operators left to right', async () => {
    expect(await members(sheet, { baseGroup: '0-8:2 ^4', groupType: 'point' })).toEqual([0, 2, 6, 8]);
    expect(await members(sheet, { baseGroup: '!1' })).toEqual([0, 2, 3]);
    expect(await members(sheet, { baseGroup: '* &1-2' })).toEqual([1, 2]);
    expect(await members(sheet, { baseGroup: '@primnum>2' })).toEqual([3]);
  });

  it('keeps what lies in the box, surface included', async () => {
    const box = { bounding: true, center: [0, 1, 0], size: [2, 0, 2] };
    expect(await members(cube, { ...box, groupType: 'point' })).toHaveLength(4);
    expect(await members(cube, box)).toHaveLength(1);
    expect(await members(cube, { ...box, includePartial: true })).toHaveLength(5);
    // Decimals that do not add up exactly in binary still count as on the surface.
    const tenths = boxGeometry({ size: [0.1, 0.1, 0.1], center: [0.7, 0.7, 0.7] });
    expect(await members(tenths, { bounding: true, center: [0.7, 0.7, 0.7], size: [0.1, 0.1, 0.1] })).toHaveLength(6);
    expect(await members(rectangleGeometry({ size: [1, 1], center: [0, 0] }), { bounding: true })).toEqual([0]);
  });

  it('keeps what faces a direction', async () => {
    const up = await members(cube, { normals: true, spreadAngle: 0, direction: [0, 9, 0] });
    expect(up).toEqual(await members(cube, { baseGroup: '@P.y>=1' }));
    expect(await members(cube, { normals: true, spreadAngle: 0, opposite: true })).toHaveLength(2);
    expect(await members(cube, { normals: true, spreadAngle: 90 })).toHaveLength(5);
    // Without N a corner takes the mean of its three faces, 54.7 degrees from up.
    expect(await members(cube, { normals: true, spreadAngle: 54, groupType: 'point' })).toHaveLength(0);
    expect(await members(cube, { normals: true, spreadAngle: 55, groupType: 'point' })).toHaveLength(4);
    const N = { storage: 'f64', size: 3, data: Float64Array.from({ length: 24 }, (_, i) => (i === 1 ? 1 : i % 3 === 0 ? 1 : 0)) } as const;
    N.data[0] = 0;
    expect(await members(setAttribute(cube, 'point', 'N', N), { normals: true, groupType: 'point' })).toEqual([0]);
    expect(await members(circleGeometry(), { normals: true, direction: [0, 0, 1], spreadAngle: 180 })).toEqual([]);
  });

  it('merges with the group already there', async () => {
    const has = setGroup(sheet, 'primitive', 'g', [0, 1]);
    const merged = (initialMerge: string) => members(has, { baseGroup: '1-2', initialMerge });
    expect(await merged('replace')).toEqual([1, 2]);
    expect(await merged('union')).toEqual([0, 1, 2]);
    expect(await merged('intersect')).toEqual([1]);
    expect(await merged('subtract')).toEqual([0]);
    expect(await members(sheet, { baseGroup: '1', initialMerge: 'union' })).toEqual([1]);
    expect(groupIndices(has.primitiveGroups.g!)).toEqual([0, 1]);
  });

  it('says what is wrong with a selection', async () => {
    const wrong = (values: Values) => cook('Group', setGroup(named, 'point', 'rim', [0]), values);
    await expect(wrong({ groupName: 'my group' })).rejects.toThrow('geometry/group-name');
    await expect(wrong({ baseGroup: 'rim' })).rejects.toThrow('rim is a point group');
    await expect(wrong({ baseGroup: '@name=stem', groupType: 'point' })).rejects.toThrow('it is on primitive');
    await expect(wrong({ baseGroup: '@name>3' })).rejects.toThrow('is text');
    await expect(wrong({ baseGroup: '@P.y>high' })).rejects.toThrow('not a number');
    await expect(wrong({ baseGroup: '@P[7]>1' })).rejects.toThrow('3 components');
    await expect(wrong({ baseGroup: '@name="a' })).rejects.toThrow('unclosed quote');
    await expect(wrong({ baseGroup: '@name' })).rejects.toThrow('cannot read');
    await expect(wrong({ normals: true, direction: [0, 0, 0] })).rejects.toThrow('geometry/group-direction');
    await expect(wrong({ bounding: true, size: [-1, 1, 1] })).rejects.toThrow('geometry/group-bounds');
  });

  it('cooks with nothing connected', async () => {
    const result = await cook('Group', undefined, { baseGroup: '@name=a other', bounding: true, normals: true, groupType: 'point' });
    expect(result.pointGroups.group1).toHaveLength(0);
    expect((await cook('Delete', undefined, { group: 'other' })).pointCount).toBe(0);
  });
});

describe('Delete', () => {
  it('deletes primitives with their unused points, and keeps attributes and groups in step', async () => {
    let source = setGroup(named, 'primitive', 'g', [0]);
    source = setGroup(source, 'primitive', 'last', [3]);
    source = setGroup(source, 'point', 'middle', [centreOf(sheet)]);
    source = setAttribute(source, 'vertex', 'corner', { storage: 'i32', size: 1, data: Int32Array.from({ length: 16 }, (_, i) => i) });
    const result = await cook('Delete', source, { group: 'g' });
    // The corner only face 0 used has gone; the shared points have not.
    expect([result.primitiveCount, result.pointCount, result.vertexCount]).toEqual([3, 8, 12]);
    expect([0, 1, 2].map((i) => readAttribute(result.primitive.name!, i))).toEqual(['leaf_b', 'stem', '']);
    expect(Array.from((result.vertex.corner as { data: Int32Array }).data)).toEqual(Array.from({ length: 12 }, (_, i) => i + 4));
    expect(groupIndices(result.primitiveGroups.last!)).toEqual([2]);
    expect(readAttribute(result.point.P!, groupIndices(result.pointGroups.middle!)[0]!)).toEqual([0, 0, 0]);
    for (let vertex = 0; vertex < 12; vertex += 1)
      expect(readAttribute(result.point.P!, result.topology.vertexPoints[vertex]!))
        .toEqual(readAttribute(source.point.P!, source.topology.vertexPoints[vertex + 4]!));
    expect(result.primitiveGroups.g).toBeDefined();
    expect((await cook('Delete', source, { group: 'g', deleteUnusedGroups: true })).primitiveGroups).not.toHaveProperty('g');
    expect((await cook('Delete', source, { group: 'g', keepPoints: true })).pointCount).toBe(9);
  });

  it('keeps only the group when inverted', async () => {
    const result = await cook('Delete', setGroup(named, 'primitive', 'g', [2]), { group: 'g', deleteNonSelected: true });
    expect([result.primitiveCount, result.pointCount]).toEqual([1, 4]);
    expect(readAttribute(result.primitive.name!, 0)).toBe('stem');
  });

  it('deletes whole faces with a point, never leaving a broken one', async () => {
    const corner = await cook('Delete', sheet, { group: '0', groupType: 'point' });
    expect([corner.primitiveCount, corner.pointCount]).toEqual([3, 8]);
    const middle = await cook('Delete', sheet, { group: String(centreOf(sheet)), groupType: 'point' });
    expect([middle.primitiveCount, middle.pointCount]).toEqual([0, 0]);
    expect((await cook('Delete', sheet, { group: String(centreOf(sheet)), groupType: 'point', keepPoints: true })).pointCount).toBe(8);
    expect((await cook('Delete', circleGeometry(), { group: '1', groupType: 'point' })).primitiveCount).toBe(0);
  });

  it('leaves points no primitive used', async () => {
    const cloud = new GeometryBuilder({ positionSize: 3 });
    cloud.addPoints([5, 5, 5, 6, 6, 6]);
    const both = mergeGeometries([cube, cloud.build()]);
    expect((await cook('Delete', both, { group: '*', groupType: 'primitive' })).pointCount).toBe(2);
    expect((await cook('Delete', cloud.build(), { group: '0' })).pointCount).toBe(1);
  });

  it('guesses the group type, and asks when it cannot', async () => {
    const both = setGroup(setGroup(sheet, 'point', 'a', [0]), 'primitive', 'b', [0]);
    expect((await cook('Delete', both, { group: 'a' })).pointCount).toBe(8);
    expect((await cook('Delete', both, { group: 'b' })).primitiveCount).toBe(3);
    await expect(cook('Delete', both, { group: '?' })).rejects.toThrow('both a point and a primitive group');
    await expect(cook('Delete', both, { group: '0-3' })).rejects.toThrow('set the group type');
    await expect(cook('Delete', both, { group: 'c' })).rejects.toThrow('geometry/group-missing');
    expect(await cook('Delete', both)).toBe(both);
  });

  it('works on a Boolean: the cut faces go, and one of two parts stays a solid', async () => {
    const drilled = await booleanGeometry(solidKernel, 'subtract', cube, boxGeometry({ size: [1, 1, 4] }), 'cut');
    const open = await cook('Delete', drilled, { group: 'cut' });
    expect(open.primitiveCount).toBe(drilled.primitiveCount - groupIndices(drilled.primitiveGroups.cut!).length);
    expect(analyseMesh(open).solid).toBe(false);
    const pair = mergeGeometries([cube, sphereGeometry({ radius: [1, 1, 1], center: [5, 0, 0] })]);
    const right = await cook('Group', pair, { groupName: 'right', bounding: true, center: [5, 0, 0], size: [2, 2, 2] });
    const left = analyseMesh(await cook('Delete', right, { group: 'right' }));
    expect([left.solid, left.volume]).toEqual([true, 8]);
  });
});
