/** Smoothing a distance volume, and what VolumeReshape and VolumeSmooth share. */
import assert from "node:assert/strict";
import test from "node:test";

import { reshapeVolume, smoothVolume, transform3DMatrix, transformGeometry3D } from "../dist/geometry/index.js";
import { builtinNodeRegistrations } from "../dist/builtins/index.js";
import { sphere, box, field, errors, near, held } from "./distanceFixtures.mjs";
import { geometryOf, grid } from "./volumeFixtures.mjs";

const smooth = (volume, radius) => smoothVolume(geometryOf([volume]), { radius }).volumes[0];

test("smoothing takes the bumps off a sphere and keeps its size", () => {
  const clean = smooth(field(sphere(0.7)), 0.3);
  const ball = held(field(sphere(0.7)));
  assert.ok(Math.abs(held(clean) / ball - 1) < 0.003, `${held(clean) / ball}`);
  const bumpy = field((x, y, z) => sphere(0.7)(x, y, z) + 0.04 * Math.sin(25 * x) * Math.sin(25 * y + 1) * Math.sin(25 * z + 2));
  const smoothed = smooth(bumpy, 0.3);
  const rough = errors(bumpy, sphere(0.7)).near, left = errors(smoothed, sphere(0.7)).near;
  assert.ok(left < rough / 4, `${rough} to ${left}`);
  assert.ok(Math.abs(held(smoothed) / held(bumpy) - 1) < 0.01);
});

test("the axes go along, turned and mirrored", () => {
  const matrix = transform3DMatrix({ translate: [3, 1, -2], rotate: [20, 40, 70] });
  const move = (geometry) => transformGeometry3D(geometry, matrix);
  const source = geometryOf([field(box(0.8, 0.3, 0.5))]);
  for (const change of [
    (geometry) => reshapeVolume(geometry, { operation: "dilate", distance: 0.4 }),
    (geometry) => smoothVolume(geometry, { radius: 0.2 }),
  ]) {
    const [first] = change(move(source)).volumes, [second] = move(change(source)).volumes;
    assert.deepEqual(first.size, second.size);
    first.origin.forEach((value, axis) => assert.ok(Math.abs(value - second.origin[axis]) < 1e-6));
    assert.ok(first.data.every((value, index) => Math.abs(value - second.data[index]) < 1e-5));
  }
});

test("only the named distance volumes change, and the rest is shared", () => {
  const body = field(sphere(0.5), { name: "body" }), other = field(sphere(0.6), { name: "other" }), fog = grid("fog");
  const geometry = geometryOf([0, body, fog, other]);
  for (const change of [(options) => reshapeVolume(geometry, options), (options) => smoothVolume(geometry, options)]) {
    const result = change({ name: "body" });
    assert.notEqual(result.volumes[0].data, body.data);
    assert.deepEqual([result.volumes[1], result.volumes[2]], [fog, other]);
    assert.equal(result.volumes[2].data, other.data);
    assert.equal(result.point.P.data, geometry.point.P.data);
    assert.throws(() => change({ name: "nobody" }), /"body", "fog", "other"/);
    assert.throws(() => change({}), /"fog" is a density volume/);
  }
  assert.equal(reshapeVolume(geometry, { name: "body", distance: 0 }), geometry);
  assert.throws(() => reshapeVolume(geometry, { name: "body", distance: -1 }), /0 or more/);
});

test("the nodes follow their parameters", async () => {
  const cook = async (id, inputs, props) => {
    const { definition, loadExecute } = builtinNodeRegistrations.find((item) => item.moduleId === id);
    const plain = (entries) => Object.fromEntries(Object.entries(entries).map(([key, item]) => [key, item.default]));
    let result;
    await (await loadExecute("server"))({
      inputs: { ...plain(definition.inputs), geometry: geometryOf([field(sphere(0.6))]), ...inputs },
      props: { ...plain(definition.props), ...props },
      outputs: { geometry: { set: (value) => (result = value) } },
    });
    return result.volumes[0];
  };
  near(await cook("cascade.geo.VolumeReshape", {}, {}), sphere(0.7));
  near(await cook("cascade.geo.VolumeReshape", { distance: 0.3 }, { operation: "erode" }), sphere(0.3));
  near(await cook("cascade.geo.VolumeReshape", { thickness: 0.2 }, { operation: "shell", side: "outside" }), (...place) => Math.abs(sphere(0.7)(...place)) - 0.1);
  near(await cook("cascade.geo.VolumeSmooth", { radius: 0.2 }, {}), sphere(0.6), 0.3, 0.03);
});
