import assert from "node:assert/strict";
import test from "node:test";

import { createVolume } from "@cascade/contracts";
import { redistance } from "../dist/geometry/distanceGrid.js";
import { reshapeVolume, smoothVolume, transform3DMatrix, transformGeometry3D } from "../dist/geometry/index.js";
import { builtinNodeRegistrations } from "../dist/builtins/index.js";
import { geometryOf, grid } from "./volumeFixtures.mjs";

const VOXEL = 1 / 32;
const sphere = (r) => (x, y, z) => Math.hypot(x, y, z) - r;
/** A box of half-sides a, b, c with its edges rounded outwards by `round`. */
const box = (a, b = a, c = a, round = 0) => (x, y, z) => {
  const past = [Math.abs(x) - a, Math.abs(y) - b, Math.abs(z) - c];
  return Math.hypot(...past.map((value) => Math.max(value, 0))) + Math.min(0, Math.max(...past)) - round;
};
const turned = (shape) => (x, y, z) => {
  const c = Math.cos(0.5), s = Math.sin(0.5);
  const X = c * x - s * y, Y = s * x + c * y;
  return shape(X, c * Y - s * z, s * Y + c * z);
};

/** Samples mid-voxel, `half` world units each way from the middle. */
function field(shape, { half = 1, name = "distance", ...parts } = {}) {
  const n = Math.round((2 * half) / VOXEL), first = -half + VOXEL / 2;
  const data = new Float32Array(n ** 3);
  for (let at = 0; at < data.length; at += 1)
    data[at] = shape(first + (at % n) * VOXEL, first + (Math.floor(at / n) % n) * VOXEL, first + Math.floor(at / n / n) * VOXEL);
  return createVolume({ name, class: "distance", size: [n, n, n], origin: [first, first, first], voxelSize: VOXEL, data, ...parts });
}
/** Every sample and its world position. */
function each({ size: [nx, ny], origin, voxelSize, axes, data }, visit) {
  data.forEach((value, at) => {
    const g = [at % nx, Math.floor(at / nx) % ny, Math.floor(at / nx / ny)];
    visit(value, ...[0, 1, 2].map((axis) => origin[axis] + voxelSize * (g[0] * axes[axis] + g[1] * axes[3 + axis] + g[2] * axes[6 + axis])));
  });
}
/** Errors in voxels: the worst anywhere, and the mean within 1.5 voxels of the surface. */
function errors(volume, shape) {
  let worst = 0, sum = 0, count = 0;
  each(volume, (value, x, y, z) => {
    const truth = shape(x, y, z), error = Math.abs(value - truth) / volume.voxelSize;
    worst = Math.max(worst, error);
    if (Math.abs(truth) < 1.5 * volume.voxelSize) {
      sum += error;
      count += 1;
    }
  });
  return { worst, near: sum / count };
}
function near(volume, shape, worst = 0.3, mean = 0.02) {
  const found = errors(volume, shape);
  assert.ok(found.worst < worst && found.near < mean, `worst ${found.worst}, near the surface ${found.near}`);
}
/** The space inside, each sample counting for the part of its voxel that is in. */
const held = ({ data, voxelSize }) =>
  data.reduce((total, value) => total + Math.min(1, Math.max(0, 0.5 - value / voxelSize)), 0) * voxelSize ** 3;
const at = (volume, ...place) => {
  let best = Infinity, found = NaN;
  each(volume, (value, x, y, z) => {
    const away = Math.hypot(x - place[0], y - place[1], z - place[2]);
    if (away < best) [best, found] = [away, value];
  });
  return found;
};
const reshape = (volume, options) => reshapeVolume(geometryOf([volume]), options).volumes[0];
const smooth = (volume, radius) => smoothVolume(geometryOf([volume]), { radius }).volumes[0];
const isEmpty = (volume) => volume.data.every((value) => value >= 0);

test("a wrong field becomes the distance to its own surface", () => {
  for (const shape of [sphere(0.7), box(0.55), turned(box(0.5))])
    for (const scale of [1, 3, 0.4]) {
      const wrong = field((...place) => shape(...place) * scale);
      const data = wrong.data.map((value) => value / VOXEL);
      assert.equal(redistance({ size: wrong.size, data, start: [0, 0, 0] }), true);
      near({ ...wrong, data: data.map((value) => value * VOXEL) }, shape);
    }
  // Not a scale: steeper further out.
  const bent = field((...place) => { const d = sphere(0.7)(...place) / VOXEL; return d * (1 + d * d / 40); });
  const data = bent.data.slice();
  redistance({ size: bent.size, data, start: [0, 0, 0] });
  near({ ...bent, data: data.map((value) => value * VOXEL) }, sphere(0.7), 0.35, 0.1);
  const nothing = new Float32Array(27).fill(2);
  assert.equal(redistance({ size: [3, 3, 3], data: nothing, start: [0, 0, 0] }), false);
  assert.ok(nothing.every((value) => value === 2));
});

test("noise, steps and lone samples end, in finite numbers", () => {
  let state = 1;
  const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
  const size = [14, 13, 12], count = 14 * 13 * 12;
  for (let round = 0; round < 150; round += 1) {
    const reach = 10 ** (random() * 6 - 3), rare = random();
    const data = Float32Array.from({ length: count }, () => {
      const value = round % 3 === 0 ? Math.sign(random() - rare) : (random() - rare) * reach;
      return random() < 0.1 ? 0 : value;
    });
    for (const side of [0, 1, -1])
      for (const doubtful of [0, 1, -1]) {
        const copy = data.slice();
        redistance({ size, data: copy, start: [0, 0, 0] }, side, doubtful);
        assert.ok(copy.every((value, index) => Number.isFinite(value) && value < 0 === data[index] < 0));
      }
  }
});

test("growing and shrinking match the exact answer", () => {
  near(reshape(field(sphere(0.6)), { operation: "dilate", distance: 0.2 }), sphere(0.8));
  near(reshape(field(sphere(0.6)), { operation: "erode", distance: 0.2 }), sphere(0.4));
  for (const turn of [(shape) => shape, turned]) {
    near(reshape(field(turn(box(0.45))), { operation: "dilate", distance: 0.2 }), turn(box(0.45, 0.45, 0.45, 0.2)));
    near(reshape(field(turn(box(0.55))), { operation: "erode", distance: 0.2 }), turn(box(0.35)));
  }
});

test("a solid grown past the grid's edge is not cut flat, and one cut by the edge is closed there", () => {
  const grown = reshape(field(sphere(0.9)), { operation: "dilate", distance: 0.5 });
  assert.ok(grown.size.every((n) => n > 64));
  near(grown, sphere(1.4));
  // A sphere half outside its grid is a closed solid with flat sides, as VolumeToMesh makes it.
  const cut = reshape(field(sphere(1.2)), { operation: "dilate", distance: 0.25 });
  // Its flat side was at 1, so it is at 1.25 now, and this sample is 1.5 voxels past it.
  assert.ok(Math.abs(at(cut, 1.296875, 0, 0) - 1.5 * VOXEL) < 0.1 * VOXEL);
  assert.ok(at(cut, 1.1, 0, 0) < 0);
});

test("a grid too large is refused before it is made", () => {
  assert.throws(() => reshape(field(sphere(0.6)), { distance: 40 }), /volume-too-large/);
});

test("close fills a slot and open removes a fin, and the rest stays", () => {
  const slot = (x, y, z) => Math.max(box(0.6)(x, y, z), -box(0.1, 0.4, 2)(x, y - 0.4, z));
  const block = field(slot);
  assert.ok(at(block, 0, 0.3, 0) > 0);
  const closed = reshape(block, { operation: "close", distance: 0.15 });
  assert.ok(at(closed, 0, 0.3, 0) < 0);
  assert.ok(Math.abs(at(closed, 0.3, 0.6, 0)) < VOXEL);
  const fin = (x, y, z) => Math.min(box(0.4)(x, y, z), box(0.08, 0.8, 0.3)(x, y, z));
  const finned = field(fin);
  assert.ok(at(finned, 0, 0.7, 0) < 0);
  const opened = reshape(finned, { operation: "open", distance: 0.12 });
  assert.ok(at(opened, 0, 0.7, 0) > 0);
  assert.ok(Math.abs(held(opened) / held(field(box(0.28, 0.28, 0.28, 0.12))) - 1) < 0.03);
});

test("a shell has its wall where asked, and a hollow", () => {
  const ball = (r) => (4 / 3) * Math.PI * r ** 3;
  for (const [side, outer] of [["inside", 0.7], ["centered", 0.8], ["outside", 0.9]]) {
    const wall = reshape(field(sphere(0.7)), { operation: "shell", thickness: 0.2, side });
    near(wall, (...place) => Math.abs(sphere(outer - 0.1)(...place)) - 0.1, 0.35);
    assert.ok(at(wall, 0, 0, 0) > 0);
    assert.ok(Math.abs(held(wall) / (ball(outer) - ball(outer - 0.2)) - 1) < 0.01);
  }
  assert.throws(() => reshape(field(sphere(0.7)), { operation: "shell", thickness: VOXEL }), /at least 0.0469/);
});

test("a volume with nothing left inside is still a volume, and stays empty", () => {
  for (const operation of ["erode", "open"]) {
    const empty = reshape(field(sphere(0.3)), { operation, distance: 0.5 });
    assert.ok(isEmpty(empty));
    for (const next of ["dilate", "close", "shell"]) assert.equal(reshape(empty, { operation: next, distance: 2, thickness: 0.5 }), empty);
    assert.equal(smooth(empty, 0.3), empty);
  }
});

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
