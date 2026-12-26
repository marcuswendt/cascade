import assert from "node:assert/strict";
import test from "node:test";

import {
  GeometryBuilder,
  analyseMesh,
  bendGeometry,
  boxGeometry,
  clipGeometry,
  getPosition,
  groupIndices,
  mirrorGeometry,
  mountainGeometry,
  polyExtrude,
  primitivePoints,
  rayGeometry,
  readAttribute,
  revolveGeometry,
  scatterGeometry,
  setAttribute,
  setGroup,
  subdivideGeometry,
  sweepGeometry,
  taperGeometry,
  torusGeometry,
  twistGeometry,
} from "../dist/index.js";
import { geoNodeRegistrations } from "../dist/builtins/geo/index.js";
import { joinHoles } from "../dist/geometry/section.js";
import { surfaceSearch } from "../dist/geometry/surface.js";

const values = (geometry, level, name) =>
  Array.from({ length: geometry[`${level}Count`] }, (_, index) => readAttribute(geometry[level][name], index));
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9, `${message ?? "value"}: ${actual} is not ${expected}`);

/** One polygon or line from a flat list of positions. */
function outline(positions, { size = 3, closed = true } = {}) {
  const builder = new GeometryBuilder({ positionSize: size });
  builder.addPolygon(positions, { closed });
  return builder;
}
const square = (size = 2) => outline(size === 2 ? [0, 0, 1, 0, 1, 1, 0, 1] : [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], { size });

/** The volume of a mesh that must be a sound solid facing outwards. */
function volume(geometry) {
  const report = analyseMesh(geometry);
  assert.deepEqual(report.problems.map(({ message }) => message), []);
  assert.equal(report.solid, true);
  return report.volume;
}
const curve = () => {
  const builder = new GeometryBuilder({ positionSize: 3 });
  builder.addPolygon([0, 0, 0, 1, 0, 0, 2, 1, 0, 3, 1, 0], { kind: "bezier" });
  return builder.build();
};

test("PolyExtrude makes a 2D outline a solid towards +Z, whichever way it was drawn", () => {
  for (const positions of [[0, 0, 1, 0, 1, 1, 0, 1], [0, 0, 0, 1, 1, 1, 1, 0]]) {
    const result = polyExtrude(outline(positions, { size: 2 }).build(), { distance: 2 });
    assert.equal(result.primitiveCount, 6);
    near(volume(result), 2);
    assert.equal(analyseMesh(result).bounds.max[2], 2);
    assert.equal(analyseMesh(result).bounds.min[2], 0);
  }
  near(volume(polyExtrude(square().build(), { distance: -2 })), 2, "pushed down it still faces out");
});

test("PolyExtrude pushes one face of a solid without a wall inside", () => {
  const result = polyExtrude(boxGeometry(), { group: Uint8Array.of(0, 0, 0, 0, 0, 1), distance: 0.5, frontGroup: "front", sideGroup: "side", backGroup: "back" });
  near(volume(result), 1.5);
  assert.equal(result.primitiveCount, 5 + 1 + 4);
  assert.equal(groupIndices(result.primitiveGroups.front).length, 1);
  assert.equal(groupIndices(result.primitiveGroups.side).length, 4);
  assert.equal(groupIndices(result.primitiveGroups.back).length, 0);
});

test("PolyExtrude of a whole connected solid is a shell of even thickness", () => {
  near(volume(polyExtrude(boxGeometry(), { divideInto: "connected", distance: 0.5 })), 8 - 1);
  near(volume(polyExtrude(boxGeometry(), { divideInto: "connected", distance: -0.25 })), 1 - 0.125);
});

test("PolyExtrude moves connected polygons as one piece", () => {
  const builder = new GeometryBuilder({ positionSize: 2 });
  builder.addPoints([0, 0, 1, 0, 2, 0, 0, 1, 1, 1, 2, 1]);
  builder.addPrimitive([0, 1, 4, 3], { closed: true });
  builder.addPrimitive([1, 2, 5, 4], { closed: true });
  const result = polyExtrude(builder.build(), { divideInto: "connected" });
  assert.equal(result.primitiveCount, 2 + 2 + 6, "no wall on the shared edge");
  near(volume(result), 2);
});

test("PolyExtrude insets the front and divides the sides", () => {
  const result = polyExtrude(square().build(), { inset: 0.25, divisions: 3 });
  assert.equal(result.primitiveCount, 2 + 4 * 3);
  near(volume(result), (1 + 0.25 + 0.5) / 3);
  assert.throws(() => polyExtrude(square().build(), { inset: 0.6 }), /too large/);
});

test("PolyExtrude keeps attributes, drops N and refuses what is not a closed polygon", () => {
  const builder = square(3);
  builder.setNumericAttribute("point", "id", [1, 2, 3, 4]);
  builder.setNumericAttribute("vertex", "uv", [5, 6, 7, 8]);
  builder.setNumericAttribute("primitive", "piece", [9]);
  builder.setNumericAttribute("point", "N", [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], 3);
  const result = polyExtrude(builder.build());
  assert.deepEqual(values(result, "point", "id"), [1, 2, 3, 4, 1, 2, 3, 4]);
  assert.ok(values(result, "primitive", "piece").every((piece) => piece === 9));
  assert.equal(result.point.N, undefined);
  assert.throws(() => polyExtrude(curve()), /resample curves first/);
  assert.throws(() => polyExtrude(outline([0, 0, 0, 1, 0, 0, 1, 1, 0], { closed: false }).build()), /closed/);
  assert.equal(polyExtrude(curve(), { group: Uint8Array.of(0) }).primitiveCount, 1, "what is not chosen passes through");
});

// Twelve divisions of a unit circle have an area of exactly 3.
test("Revolve caps an open profile into a solid, drawn either way", () => {
  for (const line of [[1, 0, 0, 1, 2, 0], [1, 2, 0, 1, 0, 0]]) {
    const profile = outline(line, { closed: false }).build();
    const result = revolveGeometry(profile, { divisions: 12, capGroup: "caps" });
    assert.equal(result.pointCount, 24);
    near(volume(result), 6);
    assert.equal(groupIndices(result.primitiveGroups.caps).length, 2);
    assert.equal(analyseMesh(revolveGeometry(profile, { divisions: 12, endCaps: false })).openEdges, 24);
  }
});

test("Revolve keeps a profile point on the axis as one point", () => {
  const result = revolveGeometry(outline([0, 0, 0, 1, 0, 0, 0, 3, 0], { closed: false }).build(), { divisions: 12 });
  assert.equal(result.pointCount, 14);
  near(volume(result), 3);
});

test("Revolve turns an arc into a solid slice", () => {
  const open = outline([1, 0, 0, 1, 2, 0], { closed: false }).build();
  for (const angles of [[0, 90], [90, 0], [30, 120]])
    near(volume(revolveGeometry(open, { type: "arc", angles, divisions: 3 })), 6 / 4);
  const ring = outline([1, 0, 0, 2, 0, 0, 2, 1, 0, 1, 1, 0]).build();
  near(volume(revolveGeometry(ring, { divisions: 12 })), 3 * (4 - 1));
  near(volume(revolveGeometry(ring, { type: "arc", angles: [0, 90], divisions: 3 })), (3 * (4 - 1)) / 4);
  assert.ok(analyseMesh(revolveGeometry(ring, { divisions: 12, reverse: true })).volume < 0);
});

test("Revolve takes any axis and refuses a profile that crosses it", () => {
  const moved = outline([5, 1, 0, 7, 1, 0], { closed: false }).build();
  near(volume(revolveGeometry(moved, { origin: [0, 0, 0], direction: [4, 0, 0], divisions: 12 })), 6);
  assert.throws(() => revolveGeometry(outline([-1, 0, 0, 1, 1, 0], { closed: false }).build()), /crosses the axis/);
  assert.throws(() => revolveGeometry(outline([0, 0, 0, 0, 1, 0], { closed: false }).build()), /lies on the axis/);
  assert.throws(() => revolveGeometry(curve()), /resample curves first/);
  assert.throws(() => revolveGeometry(moved, { divisions: 2 }), /at least 3/);
});

test("Mirror joins a solid to its image without a wall at the seam", () => {
  const result = mirrorGeometry(boxGeometry({ center: [0.5, 0, 0] }), { mirrorGroup: "image" });
  near(volume(result), 2);
  assert.equal(result.primitiveCount, 10);
  assert.equal(result.pointCount, 12);
  assert.equal(groupIndices(result.primitiveGroups.image).length, 5);
  const apart = mirrorGeometry(boxGeometry({ center: [0.5, 0, 0] }), { consolidate: false });
  assert.equal(apart.primitiveCount, 12);
});

test("Mirror clips first, takes a moved plane and can return the image alone", () => {
  near(volume(mirrorGeometry(boxGeometry({ center: [0.25, 0, 0] }), { clip: true })), 1.5);
  const image = mirrorGeometry(boxGeometry({ center: [3, 0, 0] }), { origin: [1, 0, 0], distance: 1, keepOriginal: false });
  near(volume(image), 1, "the image faces out");
  near(analyseMesh(image).bounds.min[0], 0.5);
});

test("Mirror leaves a flat outline flat", () => {
  const result = mirrorGeometry(square().build());
  assert.equal(result.point.P.size, 2);
  assert.equal(result.pointCount, 6);
  for (const primitive of [0, 1]) {
    const at = [...primitivePoints(result, primitive)].map((point) => getPosition(result, point));
    const area = at.reduce((sum, a, index) => sum + a[0] * at[(index + 1) % 4][1] - at[(index + 1) % 4][0] * a[1], 0) / 2;
    assert.equal(area, 1, "the image winds the way the original does");
  }
});

test("Clip keeps either side, and closes it when asked", () => {
  const cut = { origin: [0, 0.25, 0] };
  near(volume(clipGeometry(boxGeometry(), { ...cut, fill: true })), 0.25);
  near(volume(clipGeometry(boxGeometry(), { ...cut, keep: "below", fill: true })), 0.75);
  near(volume(clipGeometry(boxGeometry(), { distance: 0.25, direction: [0, 3, 0], fill: true })), 0.25);
  const open = clipGeometry(boxGeometry(), cut);
  assert.equal(analyseMesh(open).openEdges, 4);
  assert.equal(open.pointCount, 8);
});

test("Clip keeps both sides, joined or each closed on its own", () => {
  const joined = clipGeometry(boxGeometry(), { keep: "all", aboveGroup: "up", belowGroup: "down" });
  near(volume(joined), 1);
  assert.equal(joined.pointCount, 12);
  assert.equal(groupIndices(joined.primitiveGroups.up).length, 5);
  assert.equal(groupIndices(joined.primitiveGroups.down).length, 5);
  const split = clipGeometry(boxGeometry(), { keep: "all", fill: true, filledGroup: "cut", aboveGroup: "up" });
  near(volume(split), 1);
  assert.equal(analyseMesh(split).parts.length, 2);
  assert.equal(groupIndices(split.primitiveGroups.cut).length, 2);
  assert.equal(groupIndices(split.primitiveGroups.up).length, 6);
});

test("Clip through corners and along faces leaves no slivers", () => {
  near(volume(clipGeometry(boxGeometry(), { direction: [1, 1, 0], fill: true })), 0.5);
  near(volume(clipGeometry(boxGeometry(), { direction: [1, 1, 1], fill: true })), 0.5);
  const whole = clipGeometry(boxGeometry(), { origin: [0, -0.5, 0], fill: true });
  near(volume(whole), 1);
  assert.equal(whole.primitiveCount, 6);
  assert.equal(clipGeometry(boxGeometry(), { origin: [0, 0.5, 0], fill: true }).primitiveCount, 0);
});

test("Clip fills a cut that has a hole, and one in several pieces", () => {
  const torus = torusGeometry({ radius: [2, 0.5], rows: 24, columns: 12 });
  const all = volume(torus);
  const flat = clipGeometry(torus, { fill: true, filledGroup: "cut" });
  near(volume(flat), all / 2);
  assert.equal(groupIndices(flat.primitiveGroups.cut).length, 1, "a ring is one bridged polygon");
  const across = clipGeometry(torus, { direction: [1, 0, 0], fill: true, filledGroup: "cut" });
  near(volume(across), all / 2);
  assert.equal(groupIndices(across.primitiveGroups.cut).length, 2);
});

test("joinHoles bridges several holes and keeps the area", () => {
  const loop = (...pairs) => pairs.map(([x, y]) => ({ x, y }));
  const hole = (x, y) => loop([x, y], [x, y + 1], [x + 1, y + 1], [x + 1, y]);
  const joined = joinHoles([loop([0, 0], [10, 0], [10, 10], [0, 10]), hole(2, 2), hole(6, 2), hole(4, 6)]);
  assert.equal(joined.length, 1);
  assert.equal(joined[0].length, 4 + 3 * (4 + 2));
  const area = joined[0].reduce((sum, a, index) => {
    const b = joined[0][(index + 1) % joined[0].length];
    return sum + a.x * b.y - b.x * a.y;
  }, 0) / 2;
  assert.equal(area, 97);
});

test("Clip divides a concave polygon, and blends attributes at the cut", () => {
  // A U: two arms above y = 1.
  const builder = outline([0, 0, 3, 0, 3, 2, 2, 2, 2, 1, 1, 1, 1, 2, 0, 2], { size: 2 });
  builder.setNumericAttribute("point", "height", [0, 0, 2, 2, 1, 1, 2, 2]);
  const arms = clipGeometry(builder.build(), { origin: [0, 1.5, 0] });
  assert.equal(arms.primitiveCount, 2);
  assert.equal(arms.point.P.size, 2);
  assert.deepEqual(values(arms, "point", "height").sort(), [1.5, 1.5, 1.5, 1.5, 2, 2, 2, 2]);
  assert.equal(clipGeometry(builder.build(), { origin: [0, 1.5, 0], keep: "below" }).primitiveCount, 1);
});

test("Clip cuts lines into runs, keeps loose points on its side and refuses a cut curve", () => {
  const builder = outline([0, 0, 0, 1, 2, 0, 2, 0, 0, 3, 2, 0], { closed: false });
  builder.addPoints([9, 5, 0, 9, -5, 0]);
  const result = clipGeometry(builder.build(), { origin: [0, 1, 0] });
  assert.deepEqual([...result.topology.offsets], [0, 3, 5]);
  assert.equal(result.pointCount, 5 + 1);
  assert.throws(() => clipGeometry(curve(), { origin: [0, 0.5, 0] }), /resample curves first/);
  assert.equal(clipGeometry(curve(), { origin: [0, -1, 0] }).primitiveCount, 1, "a curve the plane misses passes");
});

test("a plane or axis with no direction is refused", () => {
  assert.throws(() => clipGeometry(boxGeometry(), { direction: [0, 0, 0] }), /Direction/);
  assert.throws(() => mirrorGeometry(boxGeometry(), { direction: [0, 0, 0] }), /Direction/);
});

test("the four nodes cook through their registrations with default values", async () => {
  const cook = async (name, geometry, given = {}) => {
    const { definition, loadExecute } = geoNodeRegistrations.find(({ moduleId }) => moduleId === `cascade.geo.${name}`);
    const pick = (set) => Object.fromEntries(Object.entries(set).map(([key, item]) => [key, given[key] ?? item.default]));
    let result;
    const execute = await loadExecute("server");
    await execute({ inputs: { ...pick(definition.inputs), geometry }, props: pick(definition.props), outputs: { geometry: { set: (value) => { result = value; } } } });
    return result;
  };
  near(volume(await cook("PolyExtrude", square().build())), 1);
  near(volume(await cook("PolyExtrude", boxGeometry(), { group: "5" })), 2);
  near(volume(await cook("Revolve", outline([1, 0, 0, 1, 1, 0], { closed: false }).build(), { divisions: 12 })), 3);
  near(volume(await cook("Mirror", boxGeometry({ center: [0.5, 0, 0] }))), 2);
  near(volume(await cook("Clip", boxGeometry(), { fill: true })), 0.5);
  const top = async (name, given) => analyseMesh(await cook(name, bar(), given)).bounds.max;
  near((await top("Bend", { angle: 180, region: "set", length: 2 }))[1], 2 / Math.PI + 0.5);
  closeTo(await top("Twist", { angle: 0 }), [0.5, 2, 0.5]);
  assert.ok((await top("Twist"))[0] > 0.6);
  near(analyseMesh(await cook("Taper", bar(), { across: "up", scale: 3 })).bounds.max[0], 1.5);
  near((await cook("Ray", dots([0, 5, 0]), { surface: boxGeometry(), directionFrom: "vector" })).point.P.data[1], 0.5);
  near((await cook("Ray", dots([0, 5, 0]), { surface: boxGeometry(), method: "nearest", limitDistance: true })).point.P.data[1], 5);
  for (const name of ["PolyExtrude", "Revolve", "Mirror", "Clip", "Bend", "Twist", "Taper", "Ray"])
    assert.equal((await cook(name, undefined)).pointCount, 0, `${name} takes an unconnected input`);
});

const pscale = (geometry, sizes) => setAttribute(geometry, "point", "pscale", { storage: "f64", size: 1, data: Float64Array.from(sizes) });
const path = (positions, closed = false) => outline(positions, { closed }).build();
/** A unit square around the origin, drawn either way round. */
const section = (reversed = false) => path(reversed ? [-0.5, -0.5, 0, -0.5, 0.5, 0, 0.5, 0.5, 0, 0.5, -0.5, 0] : [-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], true);

test("Sweep makes a solid of a section along a line in any direction, whichever way it was drawn", () => {
  for (const end of [[0, 0, 2], [0, 2, 0], [0, -2, 0], [2, 0, 0], [0, 0, -2]])
    for (const reversed of [false, true]) {
      const result = sweepGeometry(path([0, 0, 0, ...end]), section(reversed), { shape: "section", capGroup: "caps" });
      near(volume(result), 2);
      assert.equal(result.primitiveCount, 6);
      assert.equal(groupIndices(result.primitiveGroups.caps).length, 2);
    }
  assert.ok(analyseMesh(sweepGeometry(path([0, 0, 0, 0, 0, 2]), section(), { shape: "section", reverse: true })).volume < 0);
});

test("Sweep keeps its thickness in corners, open and closed", () => {
  const elbow = path([0, 0, 0, 4, 0, 0, 4, 4, 0]);
  near(volume(sweepGeometry(elbow, section(), { shape: "section" })), 8);
  assert.ok(volume(sweepGeometry(elbow, section(), { shape: "section", stretch: false })) < 7);
  const frame = sweepGeometry(path([0, 0, 0, 4, 0, 0, 4, 4, 0, 0, 4, 0], true), section(), { shape: "section" });
  near(volume(frame), 16);
  assert.equal(frame.primitiveCount, 16, "a closed curve has no caps");
});

test("Sweep closes a curve that leaves its plane without a jump at the seam", () => {
  const positions = [];
  for (let step = 0; step < 48; step += 1) {
    const angle = (step / 48) * Math.PI * 2;
    positions.push(3 * Math.cos(angle), 3 * Math.sin(angle), Math.sin(2 * angle));
  }
  const result = sweepGeometry(path(positions, true), undefined, { radius: 0.2, columns: 12 });
  volume(result);
  const gap = (row, next) => Math.hypot(...getPosition(result, row * 12).map((value, axis) => value - getPosition(result, next * 12)[axis]));
  const gaps = Array.from({ length: 48 }, (_, row) => gap(row, (row + 1) % 48));
  assert.ok(gaps[47] < 1.2 * Math.max(...gaps.slice(0, 47)), `the seam is ${gaps[47]}`);
});

test("Sweep sizes sections by pscale, and a size of zero makes a point", () => {
  const cone = sweepGeometry(pscale(path([0, 0, 0, 0, 0, 3]), [1, 0]), section(), { shape: "section" });
  near(volume(cone), 1);
  assert.equal(cone.pointCount, 5);
  assert.equal(cone.point.pscale, undefined);
});

test("Sweep twists by distance and rolls", () => {
  const spine = path([0, 0, 0, 0, 0, 1, 0, 0, 4]);
  const at = (options, point) => getPosition(sweepGeometry(spine, undefined, { shape: "ribbon", radius: 1, columns: 1, up: [0, 1, 0], ...options }), point);
  at({ twist: 360 }, 3).forEach((value, axis) => near(value, [0, 1, 1][axis]));
  at({ roll: 90 }, 1).forEach((value, axis) => near(value, [0, 1, 0][axis]));
});

test("Sweep faces a ribbon along its up direction, and takes attributes from both inputs", () => {
  const spine = setAttribute(path([0, 0, 0, 0, 0, 1]), "point", "heat", { storage: "f64", size: 1, data: Float64Array.of(0, 5) });
  const ribbon = sweepGeometry(spine, undefined, { shape: "ribbon", up: [0, 1, 0], columns: 2 });
  assert.equal(ribbon.primitiveCount, 2);
  assert.deepEqual(values(ribbon, "point", "heat"), [0, 0, 0, 5, 5, 5]);
  const [a, b, c] = [...primitivePoints(ribbon, 0)].map((point) => getPosition(ribbon, point));
  assert.ok((b[2] - a[2]) * (c[0] - b[0]) - (b[0] - a[0]) * (c[2] - b[2]) > 0);
  const tinted = setAttribute(section(), "point", "tint", { storage: "f64", size: 1, data: Float64Array.of(1, 2, 3, 4) });
  const both = sweepGeometry(spine, tinted, { shape: "section" });
  assert.deepEqual(values(both, "point", "tint"), [1, 2, 3, 4, 1, 2, 3, 4]);
  assert.deepEqual(values(both, "point", "heat"), [0, 0, 0, 0, 5, 5, 5, 5]);
});

test("Sweep skips repeated points and says what it cannot take", () => {
  near(volume(sweepGeometry(path([0, 0, 0, 0, 0, 0, 0, 0, 2]), section(), { shape: "section" })), 2);
  assert.equal(sweepGeometry(path([1, 1, 1, 1, 1, 1]), section(), { shape: "section" }).primitiveCount, 0);
  assert.equal(sweepGeometry(path([0, 0, 0, 0, 0, 2]), undefined, { shape: "section" }).primitiveCount, 0);
  assert.throws(() => sweepGeometry(curve(), section(), { shape: "section" }), /resample curves first/);
  assert.throws(() => sweepGeometry(path([0, 0, 0, 0, 0, 2]), undefined, { columns: 2 }), /at least 3/);
  assert.throws(() => sweepGeometry(path([0, 0, 0, 0, 0, 2]), undefined, { up: [0, 0, 1] }), /Up runs along/);
});

const floats = (size, ...data) => ({ storage: "f64", size, data: Float64Array.from(data) });
const nearAll = (actual, expected) => expected.forEach((value, axis) => near(actual[axis], value));

test("Subdivide rounds a cube to the Catmull-Clark values and keeps it solid", () => {
  const cube = boxGeometry();
  const once = subdivideGeometry(cube);
  assert.deepEqual([once.pointCount, once.primitiveCount], [8 + 12 + 6, 24]);
  nearAll(getPosition(once, 0).map(Math.abs), [5 / 18, 5 / 18, 5 / 18]);
  nearAll(getPosition(once, 8).map(Math.abs).sort(), [0, 0.375, 0.375]);
  nearAll(getPosition(once, 20).map(Math.abs).sort(), [0, 0, 0.5]);
  const thrice = subdivideGeometry(cube, { depth: 3 });
  assert.equal(thrice.primitiveCount, 6 * 4 ** 3);
  assert.ok(volume(thrice) < volume(once));
  volume(subdivideGeometry(torusGeometry(), { depth: 2 }));
});

test("Subdivide keeps the shape when bilinear or fully creased", () => {
  near(volume(subdivideGeometry(boxGeometry(), { algorithm: "bilinear", depth: 2 })), 1);
  near(volume(subdivideGeometry(boxGeometry(), { creaseWeight: 2, depth: 2 })), 1);
  const sizes = [0, 0.5, 1, 1.5, 2].map((creaseWeight) => volume(subdivideGeometry(boxGeometry(), { creaseWeight, depth: 2 })));
  sizes.slice(1).forEach((size, index) => assert.ok(size > sizes[index], `${size} after ${sizes[index]}`));
});

test("Subdivide creases only edges between chosen points", () => {
  const cube = boxGeometry();
  const top = Uint8Array.from({ length: 8 }, (_, point) => (getPosition(cube, point)[1] > 0 ? 1 : 0));
  const { bounds } = analyseMesh(subdivideGeometry(cube, { creaseWeight: 3, creasePoints: top, depth: 3 }));
  near(bounds.max[1], 0.5);
  assert.ok(bounds.min[1] > -0.5 + 0.01, `the bottom rounds: ${bounds.min[1]}`);
  const rim = subdivideGeometry(cube, { creaseWeight: 1, creasePoints: top });
  const heights = Array.from({ length: 8 }, (_, point) => getPosition(rim, point)[1]).sort((a, b) => a - b);
  near(heights[7], 0.5);
  near(heights[0], -5 / 18);
});

test("Subdivide smooths borders along themselves and holds the ends of a line", () => {
  const sheet = subdivideGeometry(square(3).build());
  nearAll(getPosition(sheet, 0), [0.125, 0.125, 0]);
  const line = subdivideGeometry(outline([0, 0, 0, 1, 2, 0, 2, 0, 0], { closed: false }).build());
  assert.deepEqual([line.pointCount, line.primitiveCount, line.topology.closed[0]], [5, 1, 0]);
  assert.deepEqual([...primitivePoints(line, 0)], [0, 3, 1, 4, 2]);
  nearAll(getPosition(line, 0), [0, 0, 0]);
  nearAll(getPosition(line, 1), [1, 1.5, 0]);
  nearAll(getPosition(line, 3), [0.5, 1, 0]);
});

test("Subdivide smooths point attributes, interpolates vertex ones and carries groups", () => {
  let sheet = setAttribute(square(3).build(), "point", "heat", floats(1, 0, 0, 8, 8));
  sheet = setAttribute(sheet, "vertex", "uv", floats(2, 0, 0, 1, 0, 1, 1, 0, 1));
  sheet = setAttribute(sheet, "point", "id", { storage: "i32", size: 1, data: Int32Array.of(4, 5, 6, 7) });
  sheet = setGroup(sheet, "point", "low", Uint8Array.of(1, 1, 0, 0));
  const result = subdivideGeometry(sheet);
  assert.deepEqual(values(result, "point", "heat"), [1, 1, 7, 7, 0, 4, 8, 4, 4]);
  assert.deepEqual(values(result, "vertex", "uv").slice(0, 4), [[0, 0], [0.5, 0], [0.5, 0.5], [0, 0.5]]);
  assert.deepEqual(values(result, "point", "id").slice(0, 4), [4, 5, 6, 7]);
  assert.deepEqual(groupIndices(result.pointGroups.low), [0, 1, 4]);
  assert.throws(() => subdivideGeometry(curve()), /resample curves first/);
  assert.throws(() => subdivideGeometry(boxGeometry(), { depth: 20 }), /million vertices/);
});

const nearestGap = (geometry) => {
  const all = Array.from({ length: geometry.pointCount }, (_, point) => getPosition(geometry, point));
  return Math.min(...all.flatMap((a, i) => all.slice(i + 1).map((b) => Math.hypot(...a.map((value, axis) => value - b[axis])))));
};

test("Scatter puts points on the surface with its normal, and more points keep the earlier ones", () => {
  const few = scatterGeometry(boxGeometry(), { count: 50, seed: 3 });
  const many = scatterGeometry(boxGeometry(), { count: 200, seed: 3 });
  assert.deepEqual([few.pointCount, few.primitiveCount], [50, 0]);
  assert.deepEqual(values(many, "point", "P").slice(0, 50), values(few, "point", "P"));
  values(many, "point", "P").forEach((at, index) => {
    const normal = readAttribute(many.point.N, index);
    near(at.reduce((sum, value, axis) => sum + value * normal[axis], 0), 0.5);
  });
  assert.notDeepEqual(values(scatterGeometry(boxGeometry(), { count: 50, seed: 4 }), "point", "P"), values(few, "point", "P"));
  const loose = scatterGeometry(boxGeometry(), { count: 200, seed: 3, even: false });
  assert.ok(nearestGap(many) > 3 * nearestGap(loose));
});

test("Scatter stays inside a concave outline and counts by area", () => {
  const ell = outline([0, 0, 0, 2, 0, 0, 2, 1, 0, 1, 1, 0, 1, 2, 0, 0, 2, 0]).build();
  const result = scatterGeometry(ell, { density: 100 });
  assert.equal(result.pointCount, 300);
  assert.ok(values(result, "point", "P").every(([x, y]) => x <= 1 || y <= 1));
});

test("Scatter follows a density attribute and a group, and reads attributes where it lands", () => {
  const sheet = setAttribute(square(3).build(), "point", "ramp", floats(1, 0, 1, 1, 0));
  for (const even of [true, false]) {
    const result = scatterGeometry(sheet, { count: 1000, densityAttribute: "ramp", even });
    const across = values(result, "point", "P").map(([x]) => x);
    values(result, "point", "ramp").forEach((value, index) => near(value, across[index]));
    const mean = across.reduce((sum, x) => sum + x, 0) / 1000;
    assert.ok(Math.abs(mean - 2 / 3) < 0.04, `mean ${mean}`);
  }
  const one = scatterGeometry(boxGeometry(), { count: 20, group: Uint8Array.of(1, 0, 0, 0, 0, 0) });
  assert.equal(new Set(values(one, "point", "N").map(String)).size, 1);
  assert.equal(scatterGeometry(outline([0, 0, 0, 1, 0, 0], { closed: false }).build(), { count: 9 }).pointCount, 0);
  assert.throws(() => scatterGeometry(sheet, { densityAttribute: "none" }), /no point or primitive attribute/);
});

test("Mountain moves points along their normals, one direction or every axis, by no more than the amplitude", () => {
  const ball = subdivideGeometry(boxGeometry(), { depth: 3 });
  const options = { amplitude: 0.1, elementSize: [0.4, 0.4, 0.4], centered: true, octaves: 3 };
  const moves = (result, source) => Array.from({ length: source.pointCount }, (_, point) => getPosition(result, point).map((value, axis) => value - (getPosition(source, point)[axis] ?? 0)));
  const rough = mountainGeometry(ball, options);
  assert.notEqual(volume(rough), volume(ball));
  const lengths = moves(rough, ball).map((move) => Math.hypot(...move));
  assert.ok(Math.max(...lengths) <= 0.1 + 1e-9 && Math.max(...lengths) > 0.02);
  const flat = subdivideGeometry(square().build(), { algorithm: "bilinear", depth: 3 });
  const land = moves(mountainGeometry(flat, { ...options, centered: false }), flat);
  assert.ok(land.every(([x, y, z]) => x === 0 && y === 0 && z >= 0), "a flat outline rises towards +Z");
  assert.ok(moves(mountainGeometry(ball, { ...options, along: "direction", direction: [3, 0, 0] }), ball).every(([, y, z]) => y === 0 && z === 0));
  assert.ok(moves(mountainGeometry(ball, { ...options, along: "all" }), ball).some(([x, y]) => Math.abs(x - y) > 0.01));
  const group = new Uint8Array(ball.pointCount).fill(1, 0, 8);
  assert.ok(moves(mountainGeometry(ball, { ...options, group }), ball).slice(8).every((move) => Math.hypot(...move) === 0));
  assert.throws(() => mountainGeometry(ball, { ...options, along: "direction", direction: [0, 0, 0] }), /length above zero/);
});

/** A 1 x 4 x 1 bar around the origin, with points every 0.25 up its length. */
const bar = () => subdivideGeometry(boxGeometry({ size: [1, 4, 1] }), { algorithm: "bilinear", depth: 4 });
const positions = (geometry) => Array.from({ length: geometry.pointCount }, (_, point) => getPosition(geometry, point));
const closeTo = (actual, expected, message) => actual.forEach((value, axis) => near(value, expected[axis], message));

test("Bend keeps the length of the middle line, and what is past the region goes on straight", () => {
  const line = outline([0, 0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0, -1, 0], { closed: false }).build();
  const set = { fit: false, length: 2, angle: 90 };
  const radius = 4 / Math.PI;
  const [start, middle, end, past, before] = positions(bendGeometry(line, set));
  closeTo(start, [0, 0, 0]);
  closeTo(middle, [radius * (1 - Math.SQRT1_2), radius * Math.SQRT1_2, 0]);
  closeTo(end, [radius, radius, 0]);
  closeTo(past, [radius + 1, radius, 0], "past the end");
  closeTo(before, [0, -1, 0], "before the start");
  closeTo(positions(bendGeometry(line, { ...set, both: true }))[4], [radius * (1 - Math.SQRT1_2), -radius * Math.SQRT1_2, 0], "both ways bend the same way");
  closeTo(positions(bendGeometry(line, { ...set, limit: false }))[3], [radius * (1 + Math.SQRT1_2), radius * Math.SQRT1_2, 0], "unlimited");
});

test("Bend keeps a solid sound, fits itself to the points, and leaves the group's others alone", () => {
  const source = bar();
  const bent = bendGeometry(source, { angle: 120 });
  assert.ok(Math.abs(volume(bent) - 4) < 0.02, "an arc through the middle keeps the volume");
  positions(bendGeometry(source, { angle: 0 })).forEach((at, point) => closeTo(at, getPosition(source, point)));
  const group = new Uint8Array(source.pointCount);
  assert.deepEqual(positions(bendGeometry(source, { group })), positions(source));
  assert.equal(bendGeometry(square(2).build()).point.P.size, 3);
  assert.throws(() => bendGeometry(source, { up: [0, 2, 0] }), /Up must point away/);
  assert.throws(() => bendGeometry(source, { direction: [0, 0, 0] }), /length above zero/);
  assert.throws(() => bendGeometry(source, { fit: false, length: 0 }), /Length must be above zero/);
});

test("Twist turns the end against the start, counterclockwise seen from the end", () => {
  const rail = outline([1, 0, 0, 1, 1, 0, 1, 2, 0, 1, 3, 0, 1, -1, 0], { closed: false }).build();
  const set = { fit: false, length: 2, angle: 90 };
  const [start, middle, end, past, before] = positions(twistGeometry(rail, set));
  closeTo(start, [1, 0, 0]);
  closeTo(middle, [Math.SQRT1_2, 1, -Math.SQRT1_2]);
  closeTo(end, [0, 2, -1]);
  closeTo(past, [0, 3, -1], "past the end");
  closeTo(before, [1, -1, 0], "before the start");
  closeTo(positions(twistGeometry(rail, { ...set, both: true }))[4], [Math.SQRT1_2, -1, Math.SQRT1_2], "the other side winds on");
  closeTo(positions(twistGeometry(rail, { ...set, limit: false }))[3], [-Math.SQRT1_2, 3, -Math.SQRT1_2], "unlimited");
  closeTo(positions(twistGeometry(rail, { ...set, direction: [0, 9, 0], origin: [1, 0, 0] }))[2], [1, 2, 0], "the axis stays");
  assert.ok(Math.abs(volume(twistGeometry(bar(), { angle: 90 })) - 4) < 0.05);
  assert.throws(() => twistGeometry(rail, { angle: NaN }), /Angle must be finite/);
});

test("Taper narrows towards the end, straight or eased, one way across or both", () => {
  const rail = outline([1, 0, 1, 1, 0.5, 1, 1, 2, 1, 1, 5, 1, 1, -1, 1], { closed: false }).build();
  const set = { fit: false, length: 2, scale: 0.5 };
  const [start, quarter, end, past, before] = positions(taperGeometry(rail, set));
  closeTo(start, [1, 0, 1]);
  closeTo(quarter, [0.875, 0.5, 0.875]);
  closeTo(end, [0.5, 2, 0.5]);
  closeTo(past, [0.5, 5, 0.5], "past the end");
  closeTo(before, [1, -1, 1], "before the start");
  closeTo(positions(taperGeometry(rail, { ...set, both: true }))[4], [0.75, -1, 0.75], "the other side narrows too");
  closeTo(positions(taperGeometry(rail, { ...set, limit: false }))[3], [0, 5, 0], "unlimited stops at the tip");
  closeTo(positions(taperGeometry(rail, { ...set, smooth: true }))[1], [1 - 0.5 * 0.15625, 0.5, 1 - 0.5 * 0.15625]);
  closeTo(positions(taperGeometry(rail, { ...set, across: "up" }))[2], [0.5, 2, 1]);
  closeTo(positions(taperGeometry(rail, { ...set, across: "side" }))[2], [1, 2, 0.5]);
  // A frustum: height / 3 times (1 + 1/2 + 1/4).
  assert.ok(Math.abs(volume(taperGeometry(bar())) - 7 / 3) < 0.01);
  assert.throws(() => taperGeometry(rail, { scale: -1 }), /Scale must be zero or more/);
});

/** Loose points from a flat list. */
const dots = (...at) => outline(at.flat(), { closed: false }).build();

test("Ray drapes points along a direction, and one that misses stays", () => {
  const ground = boxGeometry({ size: [2, 2, 2] });
  const above = dots([0.3, 5, 0.2], [5, 5, 0], [-0.5, 3, 0.5], [0, 1, 0]);
  const down = { direction: [0, -3, 0] };
  const draped = rayGeometry(above, ground, { ...down, distanceAttribute: "dist", hitGroup: "hit" });
  [[0.3, 1, 0.2], [5, 5, 0], [-0.5, 1, 0.5], [0, 1, 0]].forEach((at, point) => closeTo(getPosition(draped, point), at));
  assert.deepEqual(values(draped, "point", "dist").flat(), [4, -1, 2, 0]);
  assert.deepEqual(groupIndices(draped.pointGroups.hit), [0, 2, 3]);
  const first = (options) => getPosition(rayGeometry(above, ground, { ...down, ...options }), 0)[1];
  near(first({ farthest: true }), -1);
  near(first({ maxDistance: 3.5 }), 5);
  near(first({ maxDistance: 4 }), 1);
  near(first({ scale: 0.5 }), 3);
  near(first({ lift: 0.25 }), 1.25);
  near(first({ facing: "reverse" }), 5);
  near(first({ direction: [0, 1, 0], facing: "both" }), 1);
  near(first({ direction: [0, 1, 0], facing: "reverse" }), 1);
  near(first({ group: Uint8Array.of(0, 1, 1, 1) }), 5);
  near(first({ surfaceGroup: new Uint8Array(6) }), 5);
  assert.throws(() => rayGeometry(above, ground, { direction: [0, 0, 0] }), /length above zero/);
  assert.throws(() => rayGeometry(above, ground, { ...down, distanceAttribute: "P" }), /cannot be written to P/);
});

test("Ray follows the points' normals and can take the surface's, moving or not", () => {
  const ball = subdivideGeometry(boxGeometry({ size: [1, 1, 1] }), { depth: 3 });
  const room = boxGeometry({ size: [4, 4, 4] });
  const wrapped = rayGeometry(ball, room, { normals: true });
  for (let point = 0; point < wrapped.pointCount; point += 1) {
    near(Math.max(...getPosition(wrapped, point).map(Math.abs)), 2, "on a wall");
    near(Math.max(...readAttribute(wrapped.point.N, point).map(Math.abs)), 1, "square to a wall");
  }
  assert.equal(rayGeometry(ball, room).point.N, undefined);
  const still = rayGeometry(ball, room, { move: false, distanceAttribute: "dist" });
  assert.deepEqual(positions(still), positions(ball));
  assert.ok(values(still, "point", "dist").flat().every((distance) => distance > 1));
  assert.deepEqual(positions(rayGeometry(ball, outline([0, 0, 0], { closed: false }).build())), positions(ball), "nothing to land on");
});

test("Ray's search finds what trying every triangle finds", () => {
  const surface = mountainGeometry(torusGeometry(), { amplitude: 0.1, elementSize: [0.5, 0.5, 0.5], octaves: 2 });
  const whole = surfaceSearch(surface);
  const single = Array.from({ length: surface.primitiveCount }, (_, primitive) => surfaceSearch(surface, Uint8Array.from({ length: surface.primitiveCount }, (__, index) => (index === primitive ? 1 : 0))));
  let hits = 0;
  for (let index = 0; index < 60; index += 1) {
    const from = [Math.sin(index * 1.7) * 2, Math.cos(index * 2.3), Math.sin(index * 3.1) * 2];
    const length = Math.hypot(...from);
    const way = from.map((value, axis) => -value / length + [0.2, 0.1, -0.1][axis]);
    const unitWay = way.map((value) => value / Math.hypot(...way));
    const every = (query) => single.map(query).filter(Boolean).map(({ distance }) => distance);
    near(whole.nearest(from).distance, Math.min(...every((one) => one.nearest(from))), "nearest");
    const crossed = every((one) => one.cast(from, unitWay));
    const hit = whole.cast(from, unitWay);
    assert.equal(hit === undefined, crossed.length === 0);
    if (!hit) continue;
    hits += 1;
    near(hit.distance, Math.min(...crossed), "first");
    near(whole.cast(from, unitWay, undefined, true).distance, Math.max(...every((one) => one.cast(from, unitWay, undefined, true))), "last");
  }
  assert.ok(hits > 20, `only ${hits} rays hit`);
});

test("Ray's Minimum Distance lands on faces, edges and corners", () => {
  const box = boxGeometry({ size: [2, 2, 2] });
  const wrapped = rayGeometry(dots([0.5, 3, 0.25], [3, 3, 0.5], [2, 2, 2], [0.9, 0, 0]), box, { method: "nearest", distanceAttribute: "dist" });
  [[0.5, 1, 0.25], [1, 1, 0.5], [1, 1, 1], [1, 0, 0]].forEach((at, point) => closeTo(getPosition(wrapped, point), at));
  near(values(wrapped, "point", "dist").flat()[2], Math.sqrt(3));
});
