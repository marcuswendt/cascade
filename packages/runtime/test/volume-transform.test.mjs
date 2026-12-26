import assert from "node:assert/strict";
import test from "node:test";

import { createGeometry, checkVolume } from "@cascade/contracts";

import { builtinNodeRegistrations } from "../dist/builtins/index.js";
import { geometryBounds } from "../dist/geometry/primitives.js";
import { geometryOf, grid } from "./volumeFixtures.mjs";

const registration = builtinNodeRegistrations.find((item) => item.moduleId === "cascade.geo.Transform");
const execute = await registration.loadExecute("server");

/** Run the Transform node, with its defaults for what is not given. */
function transform(geometry, inputs = {}) {
  const defaults = Object.fromEntries(Object.entries(registration.definition.inputs)
    .filter(([name]) => name !== "geometry").map(([name, port]) => [name, port.default]));
  let result;
  execute({
    inputs: { ...defaults, ...inputs, geometry },
    props: { rotateOrder: "xyz" },
    outputs: { geometry: { set: (value) => (result = value) } },
  });
  return result;
}

const near = (actual, expected) =>
  actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-9, `${[...actual]} is not ${expected}`));

test("a move and a turn change the origin and axes and share the samples", () => {
  const before = geometryOf([grid("a", { origin: [1, 0, 0], class: "distance" })]);
  const moved = transform(before, { translate: [0, 0, 5] });
  near(moved.volumes[0].origin, [1, 0, 5]);
  assert.equal(moved.volumes[0].data, before.volumes[0].data);
  // A single number turns about z, in the shape the 2D node took.
  const turned = transform(before, { rotate: 90 });
  near(turned.volumes[0].origin, [0, 1, 0]);
  near(turned.volumes[0].axes, [0, 1, 0, -1, 0, 0, 0, 0, 1]);
  assert.equal(turned.volumes[0].voxelSize, 1);
  assert.equal(turned.volumes[0].data, before.volumes[0].data);
});

test("a mirror gives left-handed axes and shares the samples", () => {
  const before = geometryOf([grid("a", { class: "distance" })]);
  const [volume] = transform(before, { scale: [-1, 1, 1] }).volumes;
  near(volume.axes, [-1, 0, 0, 0, 1, 0, 0, 0, 1]);
  assert.equal(volume.data, before.volumes[0].data);
});

test("a uniform scale changes the voxel size, and rewrites only distances", () => {
  const before = geometryOf([grid("a", { class: "distance" }), grid("bb")]);
  const [distance, density] = transform(before, { uniformScale: 3 }).volumes;
  assert.equal(distance.voxelSize, 3);
  assert.deepEqual([...distance.data], Array(8).fill(3));
  assert.notEqual(distance.data, before.volumes[0].data);
  assert.equal(before.volumes[0].data[0], 1);
  assert.equal(density.voxelSize, 3);
  assert.equal(density.data, before.volumes[1].data);
  // The 2D node's shapes, scaled evenly in the plane only, would stretch a voxel.
  assert.throws(() => transform(before, { scale: [2, 2] }), /non-uniform scale/);
});

test("a stretch, a shear and a zero scale are refused", () => {
  const volume = geometryOf([grid("a")]);
  assert.throws(() => transform(volume, { scale: [2, 1, 1] }), /non-uniform scale/);
  assert.throws(() => transform(volume, { scale: [1, 1, 0] }), /scaled by zero/);
  assert.throws(() => transform(volume, { uniformScale: 0 }), /scaled by zero/);
});

test("points and volumes move together, and 2D points widen", () => {
  const mixed = transform(geometryOf([0, grid("a")]), { translate: [2, 0] });
  near([...mixed.point.P.data.slice(0, 3)], [2, 0, 0]);
  near(mixed.volumes[0].origin, [2, 0, 0]);
  const flat = createGeometry({
    ...geometryOf([grid("a")]),
    point: { P: { storage: "f64", size: 2, data: new Float64Array(0) } },
  });
  near(transform(flat, { translate: [1, 2] }).volumes[0].origin, [1, 2, 0]);
});

test("a thousand turns leave the axes square and the samples shared", () => {
  const before = geometryOf([grid("a", { class: "distance", origin: [1, 2, 3] })]);
  let geometry = before;
  for (let turn = 0; turn < 1000; turn += 1) geometry = transform(geometry, { rotate: [7.3, 11.1, 13.7] });
  const [volume] = geometry.volumes;
  checkVolume(volume);
  assert.equal(volume.voxelSize, 1);
  assert.equal(volume.data, before.volumes[0].data);
  assert.ok(Math.abs(Math.hypot(...volume.origin) - Math.hypot(1, 2, 3)) < 1e-9);
});

test("bounds count a volume's box", () => {
  const volume = grid("a", { origin: [5, 0, 0], voxelSize: 2 });
  assert.deepEqual(geometryBounds(geometryOf([volume])), { min: [5, 0, 0], max: [7, 2, 2] });
  assert.deepEqual(geometryBounds(geometryOf([0, volume])), { min: [0, 0, 0], max: [7, 2, 2] });
});
