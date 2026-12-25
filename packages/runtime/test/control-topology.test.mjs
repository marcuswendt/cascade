import assert from "node:assert/strict";
import test from "node:test";

import {
  GeometryBuilder,
  boxGeometry,
  cleanGeometry,
  connectPrimitives,
  fillHoles,
  fuseGeometry,
  getPosition,
  groupIndices,
  measureGeometry,
  primitivePoints,
  readAttribute,
} from "../dist/index.js";
import { geoNodeRegistrations } from "../dist/builtins/geo/index.js";

const solid = () => new GeometryBuilder({ positionSize: 3 });
const values = (geometry, level, name) =>
  Array.from({ length: geometry[`${level}Count`] }, (_, index) => readAttribute(geometry[level][name], index));
const corners = (geometry, primitive) => [...primitivePoints(geometry, primitive)];

/** A mesh from shared points and closed faces. */
function mesh(points, faces) {
  const builder = solid();
  builder.addPoints(points.flat());
  for (const face of faces) builder.addPrimitive(face, { closed: true });
  return builder;
}

/** A 1 x 1 x 1 box without the listed faces, each face tagged with its original number. */
function boxWithout(...faces) {
  const builder = solid();
  const box = boxGeometry();
  builder.addPoints(box.point.P.data);
  const kept = Array.from({ length: 6 }, (_, face) => face).filter((face) => !faces.includes(face));
  for (const face of kept) builder.addPrimitive(corners(box, face), { closed: true });
  builder.setNumericAttribute("primitive", "face", kept);
  builder.setNumericAttribute("vertex", "corner", Array.from({ length: kept.length * 4 }, (_, index) => index));
  builder.addToPrimitiveGroup("shell", 0);
  return builder.build();
}

test("Fuse at distance zero merges exact duplicates only", () => {
  const builder = solid();
  builder.addPolygon([0, 0, 0, 1, 0, 0, 1, 1, 0], { closed: true });
  builder.addPolygon([1, 0, 0, 2, 0, 0, 1.0001, 1, 0], { closed: true });
  builder.setNumericAttribute("point", "id", [10, 11, 12, 13, 14, 15]);
  builder.setNumericAttribute("vertex", "uv", [0, 1, 2, 3, 4, 5]);
  builder.addToPointGroup("right", 3);
  builder.addToPrimitiveGroup("second", 1);
  const result = fuseGeometry(builder.build(), { distance: 0 });
  assert.deepEqual(values(result, "point", "id"), [10, 11, 12, 14, 15]);
  assert.deepEqual(corners(result, 0), [0, 1, 2]);
  assert.deepEqual(corners(result, 1), [1, 3, 4]);
  assert.deepEqual(groupIndices(result.pointGroups.right), [1], "the kept point joins the merged point's groups");
  assert.deepEqual(values(result, "vertex", "uv"), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(groupIndices(result.primitiveGroups.second), [1]);
});

test("Fuse merges near points across a cell boundary and keeps the lowest one", () => {
  const builder = solid();
  // Cells are 0.1 wide: 0.099 and 0.101 fall in different ones, as do -0.001 and 0.001 on y.
  builder.addPoints([0.099, -0.001, 0, 0.101, 0.001, 0, 0.35, 0, 0]);
  builder.addPrimitive([1, 2]);
  builder.setNumericAttribute("point", "id", [7, 8, 9]);
  const result = fuseGeometry(builder.build(), { distance: 0.1 });
  assert.deepEqual(values(result, "point", "id"), [7, 9]);
  assert.deepEqual([...getPosition(result, 0)], [0.099, -0.001, 0]);
  assert.deepEqual(corners(result, 0), [0, 1]);
});

test("Fuse merges only candidates, and returns the input when nothing merges", () => {
  const builder = solid();
  builder.addPoints([0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const geometry = builder.build();
  assert.equal(fuseGeometry(geometry, { distance: 0, candidates: Uint8Array.of(0, 1, 1) }).pointCount, 2);
  assert.equal(fuseGeometry(geometry, { distance: 0, candidates: Uint8Array.of(1, 0, 0) }), geometry);
  assert.throws(() => fuseGeometry(geometry, { distance: -1 }), /distance/);
});

test("Clean removes repeated corners, flat polygons and unused points", () => {
  const builder = solid();
  builder.addPoints([5, 5, 5, 0, 0, 0, 1, 0, 0, 1, 1, 0]);
  builder.addPrimitive([1, 2, 2, 3, 1], { closed: true });
  builder.addPrimitive([1, 2], { closed: true });
  builder.addPrimitive([2, 3]);
  builder.setNumericAttribute("point", "id", [0, 1, 2, 3]);
  builder.setNumericAttribute("vertex", "corner", [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  builder.setNumericAttribute("primitive", "id", [20, 21, 22]);
  builder.addToPrimitiveGroup("line", 2);
  const geometry = builder.build();

  const result = cleanGeometry(geometry, { unusedPoints: true, degenerate: true });
  assert.deepEqual(values(result, "point", "id"), [1, 2, 3]);
  assert.deepEqual(values(result, "primitive", "id"), [20, 22]);
  assert.deepEqual(values(result, "vertex", "corner"), [0, 1, 3, 7, 8]);
  assert.deepEqual(corners(result, 0), [0, 1, 2]);
  assert.deepEqual(corners(result, 1), [1, 2]);
  assert.deepEqual(groupIndices(result.primitiveGroups.line), [1]);

  assert.equal(cleanGeometry(geometry, { unusedPoints: false, degenerate: true }).pointCount, 4);
  assert.equal(cleanGeometry(geometry, { unusedPoints: true, degenerate: false }).primitiveCount, 3);
  assert.equal(cleanGeometry(geometry, { unusedPoints: false, degenerate: false }), geometry);
});

test("Clean leaves curves alone", () => {
  const builder = solid();
  builder.addPoints([0, 0, 0, 1, 0, 0]);
  // A straight cubic whose handles sit on its anchors.
  builder.addPrimitive([0, 0, 1, 1], { kind: "bezier" });
  const geometry = builder.build();
  assert.equal(cleanGeometry(geometry, { unusedPoints: true, degenerate: true }), geometry);
});

test("FillHoles closes a missing box face with one outward polygon", () => {
  const open = boxWithout(2);
  const result = fillHoles(open, { maxSides: 0 });
  assert.equal(result.primitiveCount, 6);
  assert.equal(result.pointCount, 8);
  assert.equal(result.topology.closed[5], 1);
  assert.deepEqual(corners(result, 5).sort(), corners(boxGeometry(), 2).sort());
  for (let face = 0; face < 5; face += 1) assert.deepEqual(corners(result, face), corners(open, face));
  assert.deepEqual(values(result, "primitive", "face").slice(0, 5), [0, 1, 3, 4, 5]);
  assert.deepEqual(groupIndices(result.primitiveGroups.shell), [0]);
  // Each new corner copies a corner that sits on the same point.
  const copied = values(result, "vertex", "corner").slice(20);
  assert.deepEqual(copied.map((corner) => open.topology.vertexPoints[corner]), corners(result, 5));
  // A cap facing inward would not give the full volume.
  assert.ok(Math.abs(measureGeometry(result, { volume: true }).detail.volume - 1) < 1e-12);
  assert.equal(fillHoles(result, { maxSides: 0 }), result, "a closed box has no hole");
});

test("FillHoles respects maxSides and ignores open polygons", () => {
  const open = boxWithout(0);
  assert.equal(fillHoles(open, { maxSides: 3 }), open);
  assert.equal(fillHoles(open, { maxSides: 4 }).primitiveCount, 6);
  const builder = solid();
  builder.addPolygon([0, 0, 0, 1, 0, 0, 1, 1, 0]);
  const line = builder.build();
  assert.equal(fillHoles(line, { maxSides: 0 }), line);
});

test("FillHoles keeps holes that touch at one point separate", () => {
  // A 4 x 4 grid of quads missing two that touch at a corner, inside its rim.
  const points = [];
  for (let y = 0; y <= 4; y += 1) for (let x = 0; x <= 4; x += 1) points.push([x, y, 0]);
  const faces = [];
  for (let y = 0; y < 4; y += 1)
    for (let x = 0; x < 4; x += 1) {
      if ((x === 1 && y === 1) || (x === 2 && y === 2)) continue;
      const a = y * 5 + x;
      faces.push([a, a + 1, a + 6, a + 5]);
    }
  const result = fillHoles(mesh(points, faces).build(), { maxSides: 4 });
  const added = Array.from({ length: result.primitiveCount - 14 }, (_, index) =>
    corners(result, 14 + index).sort((a, b) => a - b));
  assert.deepEqual(added.sort((a, b) => a[0] - b[0]), [[6, 7, 11, 12], [12, 13, 17, 18]]);
});

test("FillHoles does not take a shared edge for a hole when windings differ", () => {
  const sheet = mesh([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [2, 0, 0], [2, 1, 0]], [[0, 1, 2, 3], [1, 2, 5, 4]]);
  const result = fillHoles(sheet.build(), { maxSides: 4 });
  assert.equal(result.primitiveCount, 2);
});

test("Connectivity numbers pieces by shared points or shared edges", () => {
  const apart = solid();
  apart.addPolygon([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], { closed: true });
  apart.addPolygon([5, 0, 0, 6, 0, 0, 6, 1, 0, 5, 1, 0], { closed: true });
  apart.addToPrimitiveGroup("far", 1);
  const separate = connectPrimitives(apart.build(), { name: "class", by: "point" });
  assert.deepEqual(values(separate, "primitive", "class"), [0, 1]);
  assert.deepEqual(groupIndices(separate.primitiveGroups.far), [1]);

  const points = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [2, 1, 0], [2, 2, 0], [1, 2, 0]];
  const touching = mesh(points, [[0, 1, 2, 3], [2, 4, 5, 6]]).build();
  assert.deepEqual(values(connectPrimitives(touching, { name: "piece", by: "point" }), "primitive", "piece"), [0, 0]);
  assert.deepEqual(values(connectPrimitives(touching, { name: "piece", by: "edge" }), "primitive", "piece"), [0, 1]);
  assert.deepEqual(values(connectPrimitives(boxGeometry(), { name: "piece", by: "edge" }), "primitive", "piece"), [0, 0, 0, 0, 0, 0]);
});

test("Connectivity gives one number to pieces a later polygon joins", () => {
  const points = Array.from({ length: 9 }, (_, index) => [index, index % 2, 0]);
  const joined = mesh(points, [[0, 1, 2], [3, 4, 5], [6, 7, 8], [2, 3, 1]]).build();
  assert.deepEqual(values(connectPrimitives(joined, { name: "class", by: "point" }), "primitive", "class"), [0, 0, 1, 0]);
});

test("Measure writes area and perimeter per polygon", () => {
  const builder = solid();
  builder.addPolygon([0, 0, 0, 4, 0, 0, 4, 4, 0, 0, 4, 0], { closed: true });
  builder.addPolygon([0, 0, 0, 3, 0, 0, 3, 4, 0]);
  const geometry = builder.build();
  const result = measureGeometry(geometry, { area: true, perimeter: true, volume: false });
  assert.deepEqual(values(result, "primitive", "area"), [16, 0]);
  assert.deepEqual(values(result, "primitive", "perimeter"), [16, 7]);
  assert.equal(result.detail.volume, undefined);
  assert.equal(measureGeometry(geometry, { area: false, perimeter: false, volume: false }), geometry);
});

test("Measure volume is positive outward, negative inward, wherever the box sits", () => {
  const volume = (geometry) => measureGeometry(geometry, { volume: true }).detail.volume;
  assert.ok(Math.abs(volume(boxGeometry()) - 1) < 1e-12);
  const far = boxGeometry({ size: [1, 2, 3], center: [10, -20, 30], divisions: [2, 1, 3] });
  assert.ok(Math.abs(volume(far) - 6) < 1e-9);
  const box = boxGeometry();
  const reversed = mesh(
    Array.from({ length: 8 }, (_, point) => [...getPosition(box, point)]),
    Array.from({ length: 6 }, (_, face) => corners(box, face).reverse()),
  ).build();
  assert.ok(Math.abs(volume(reversed) + 1) < 1e-12);
  const flat = new GeometryBuilder();
  flat.addPolygon([0, 0, 4, 0, 4, 4], { closed: true });
  assert.equal(volume(flat.build()), 0);
});

test("curves are refused by name where a surface is needed", () => {
  const builder = solid();
  builder.addPolygon([0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0], { kind: "bezier" });
  const curve = builder.build();
  assert.throws(() => fillHoles(curve, { maxSides: 0 }), /bezier/);
  assert.throws(() => connectPrimitives(curve, { name: "class", by: "point" }), /bezier/);
  assert.throws(() => measureGeometry(curve, { area: true }), /bezier/);
});

test("the five nodes cook through their registrations with default values", async () => {
  const cook = async (name, geometry, values = {}) => {
    const { definition, loadExecute } = geoNodeRegistrations.find(({ moduleId }) => moduleId === `cascade.geo.${name}`);
    const props = Object.fromEntries(Object.entries(definition.props).map(([key, prop]) => [key, values[key] ?? prop.default]));
    let result;
    const execute = await loadExecute("server");
    await execute({ inputs: { geometry }, props, outputs: { geometry: { set: (value) => { result = value; } } } });
    return result;
  };
  const builder = solid();
  builder.addPoints([0, 0, 0, 0, 0, 0.0005, 3, 0, 0]);
  builder.addToPointGroup("pair", 0);
  const cloud = builder.build();
  assert.equal((await cook("Fuse", cloud)).pointCount, 2);
  assert.equal((await cook("Fuse", cloud, { group: "pair" })).pointCount, 3);
  assert.equal((await cook("Clean", cloud)).pointCount, 0);
  assert.equal((await cook("FillHoles", boxWithout(4))).primitiveCount, 6);
  assert.deepEqual(values(await cook("Connectivity", boxGeometry()), "primitive", "class"), [0, 0, 0, 0, 0, 0]);
  const measured = await cook("Measure", boxGeometry(), { volume: true });
  assert.deepEqual(values(measured, "primitive", "area"), [1, 1, 1, 1, 1, 1]);
  assert.ok(Math.abs(measured.detail.volume - 1) < 1e-12);
  for (const name of ["Fuse", "Clean", "FillHoles", "Connectivity", "Measure"])
    assert.equal((await cook(name, undefined)).pointCount, 0, `${name} takes an unconnected input`);
});
