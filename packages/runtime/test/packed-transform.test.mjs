import assert from "node:assert/strict";
import test from "node:test";

import { builtinNodeRegistrations } from "../dist/builtins/index.js";
import { geometryBounds } from "../dist/geometry/primitives.js";
import { transformGeometry } from "../dist/geometry/transform.js";
import { MIRROR, SKEW, copy, expanded, flat, grid, packedGeometry, pointAt, solid, wedge } from "./packedFixtures.mjs";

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

const air = grid("air", { origin: [30, 0, 0] });
const mixed = () => packedGeometry([0, copy(solid, [10, 0, 0], SKEW), copy(wedge, [20, 0, 1]), copy(solid, [0, 7, 1], MIRROR)]);

/** The same faces, with every copy expanded by hand into ordinary ones. */
function byHand(geometry, width = 3) {
  const corners = expanded(geometry).flat();
  return {
    ...packedGeometry([0]),
    pointCount: corners.length,
    point: { P: { storage: "f64", size: width, data: Float64Array.from(corners.flatMap((corner) => corner.slice(0, width))) } },
  };
}

/** Run `apply` on the packed geometry and on the hand-expanded points: both must land alike. */
function agrees(geometry, apply) {
  const corners = byHand(geometry);
  const count = corners.pointCount;
  // Loose points are enough: only places are compared.
  const loose = {
    kind: "geometry", pointCount: count, vertexCount: 0, primitiveCount: 0, point: corners.point,
    vertex: {}, primitive: {}, detail: {}, pointGroups: {}, primitiveGroups: {},
    topology: { vertexPoints: new Int32Array(0), offsets: Int32Array.of(0), kinds: new Uint8Array(0), closed: new Uint8Array(0) },
  };
  const wanted = apply(loose);
  const moved = apply(geometry);
  // The mirrored 3D path turns ordinary faces over, so compare each face as a set of corners.
  const sorted = (points) => points.map((point) => point.map((value) => value.toFixed(9)).join()).sort();
  let start = 0;
  for (const face of expanded(moved)) {
    assert.deepEqual(sorted(face), sorted(face.map((_, index) => pointAt(wanted, start + index))));
    start += face.length;
  }
  assert.equal(start, count);
  return moved;
}

test("Transform moves the places and turns and scales the copies", () => {
  for (const inputs of [
    { translate: [1, 2, 3] },
    { rotate: [20, 30, 40], pivot: [1, 1, 1] },
    { scale: [2, 0.5, 3], rotate: [0, 0, 15] },
    { scale: [-1, 1, 1] },
    { uniformScale: 2 },
    // The shapes the 2D node took.
    { translate: [4, 5], rotate: 30, scale: [2, 1] },
  ]) {
    const moved = agrees(mixed(), (geometry) => transform(geometry, inputs));
    assert.deepEqual(moved.packed.shapes, mixed().packed.shapes);
    assert.equal(moved.packed.shapes[0], solid);
    assert.equal(moved.packed.shape.length, 3);
  }
});

test("Transform takes a shear, and leaves the packed input alone", () => {
  // Column-major: y leans into x, z into y, and x is moved.
  const shear = [1, 0, 0, 0, 0.7, 1, 0, 0, 0, 0.3, 1, 0, 2, 0, 0, 1];
  const before = mixed();
  const saved = [...before.packed.transforms];
  agrees(before, (geometry) => transformGeometry(geometry, shear));
  agrees(before, (geometry) => transformGeometry(geometry, [1, 0, 0, 0.5, 2, 0, 3, 4, 1]));
  assert.deepEqual([...before.packed.transforms], saved);
});

test("Transform keeps flat copies on flat points", () => {
  const before = packedGeometry([copy(flat, [1, 0, 0]), 4], {}, 2);
  const moved = transform(before, { translate: [1, 1], rotate: 90, scale: [2, 1] });
  assert.equal(moved.point.P.size, 2);
  agrees(before, (geometry) => transform(geometry, { translate: [1, 1], rotate: 90, scale: [2, 1] }));
  // A three-long value that stays in the plane stays flat too.
  assert.equal(transform(before, { translate: [1, 1, 0], uniformScale: 2 }).point.P.size, 2);
});

test("solid copies on flat points take the 3D path for three-dimensional values", () => {
  const before = packedGeometry([copy(solid, [1, 2, 0])], {}, 2);
  // A uniform scale scales their z, which the flat path would not.
  const scaled = transform(before, { uniformScale: 2 });
  assert.equal(scaled.point.P.size, 3);
  assert.deepEqual(expanded(scaled)[0], expanded(before)[0].map((corner) => corner.map((value) => value * 2)));
});

test("copies and a volume move together, and only the volume is strict", () => {
  const before = packedGeometry([0, copy(solid, [10, 0, 0], SKEW), air]);
  const moved = transform(before, { translate: [0, 0, 5], rotate: [0, 0, 90], uniformScale: 2 });
  const turn = ([x, y, z]) => [-2 * y, 2 * x, 2 * z + 5];
  const near = (actual, wanted) =>
    actual.forEach((value, axis) => assert.ok(Math.abs(value - wanted[axis]) < 1e-9, `${actual} is not ${wanted}`));
  const [triangle, packed] = expanded(before);
  expanded(moved)[0].forEach((corner, index) => near(corner, turn(triangle[index])));
  expanded(moved)[1].forEach((corner, index) => near(corner, turn(packed[index])));
  near(moved.volumes[0].origin, turn(air.origin));
  assert.throws(() => transform(before, { scale: [2, 1, 1] }), /non-uniform scale/);
});

test("bounds count the placed shapes", () => {
  const span = (points) => ({
    min: [0, 1, 2].map((axis) => Math.min(...points.map((point) => point[axis]))),
    max: [0, 1, 2].map((axis) => Math.max(...points.map((point) => point[axis]))),
  });
  // With no turn a copy's box is exact. Places count, as every point does.
  const straight = packedGeometry([0, copy(solid, [10, 0, 0]), copy(wedge, [-5, 2, 0], MIRROR)]);
  const places = [1, 2, 3, 4].map((index) => pointAt(straight, index));
  assert.deepEqual(geometryBounds(straight), span([...expanded(straight).flat(), ...places]));
  // A turned box holds its copy.
  const turned = transform(straight, { rotate: [30, 45, 60] });
  const { min, max } = geometryBounds(turned);
  for (const corner of expanded(turned).flat())
    corner.forEach((value, axis) => assert.ok(value >= min[axis] - 1e-9 && value <= max[axis] + 1e-9));
  assert.deepEqual(geometryBounds(packedGeometry([copy(solid, [0, 0, 0]), air])), { min: [0, 0, 0], max: [31, 1, 1.5] });
});

test("bounds are flat for flat copies and deep for solid ones on flat points", () => {
  assert.deepEqual(geometryBounds(packedGeometry([copy(flat, [1, 1, 0])], {}, 2)), { min: [1, 1], max: [3, 2] });
  assert.deepEqual(geometryBounds(packedGeometry([copy(solid, [1, 1, 0])], {}, 2)), { min: [1, 1, 0], max: [3, 2, 1.5] });
});
