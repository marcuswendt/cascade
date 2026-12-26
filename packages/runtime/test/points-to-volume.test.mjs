import assert from "node:assert/strict";
import test from "node:test";
import { createGeometry, createVolume, emptyGeometry } from "@cascade/contracts";
import { analyseMesh, combineVolumes, convertVolume, pointsToVolume, requireSolid, smoothVolume, volumeToMesh } from "../dist/geometry/index.js";

const points = (list, { size = 3, pscale, detail = {} } = {}) => createGeometry({
  ...emptyGeometry(size),
  pointCount: list.length,
  point: {
    P: { storage: "f64", size, data: Float64Array.from(list.flat()) },
    ...(pscale ? { pscale: { storage: "f32", size: 1, data: Float32Array.from(pscale) } } : {}),
  },
  detail,
});
const only = (geometry) => geometry.volumes[0];
const solid = (geometry) => requireSolid(volumeToMesh(geometry), "The result");
const ballVolume = (radius) => (4 / 3) * Math.PI * radius ** 3;
/** The largest error in voxels against `want`, for samples where `where` holds. */
function worst({ size: [a, b], origin, voxelSize, data }, want, where = () => true) {
  let most = 0, seen = 0;
  data.forEach((value, at) => {
    const p = [at % a, Math.floor(at / a) % b, Math.floor(at / a / b)].map((cell, axis) => origin[axis] + cell * voxelSize);
    const truth = want(p);
    if (!where(truth, p)) return;
    seen += 1;
    most = Math.max(most, Math.abs(value - truth) / voxelSize);
  });
  assert.ok(seen > 100, `only ${seen} samples were compared`);
  return most;
}
const ball = (p) => Math.hypot(p[0] - 0.1, p[1] - 0.2, p[2] - 0.3) - 1;
const one = (options) => pointsToVolume(points([[0.1, 0.2, 0.3]]), { radius: 1, divisions: 40, ...options });
let seed = 5;
const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const cloud = Array.from({ length: 60 }, () => [random(), random() * 0.5, random()]);

test("distance, density and distance again: the surface within 0.03 voxels, the rest within 0.3", () => {
  const back = only(convertVolume(convertVolume(one(), { to: "density" }), { to: "distance" }));
  assert.equal(back.class, "distance");
  assert.ok(worst(back, ball, (d) => Math.abs(d) < back.voxelSize) < 0.03);
  assert.ok(worst(back, ball) < 0.3);
});

test("the falloff is as wide as asked, and the grid makes room for it", () => {
  const start = one({ padding: 1 });
  for (const falloff of [0, 0.4]) {
    const fog = only(convertVolume(start, { to: "density", falloff }));
    const width = falloff || 2 * fog.voxelSize;
    // Measured again outside the old grid, so not exact there.
    assert.ok(worst(fog, (p) => Math.min(1, Math.max(0, 0.5 - ball(p) / width))) * fog.voxelSize < 0.02);
    assert.equal(fog.data[Math.floor(fog.size[0] / 2)], 0);
  }
  assert.ok(only(convertVolume(start, { to: "density", falloff: 0.4 })).size[0] > only(start).size[0]);
});

test("a dense block that fills its grid becomes a closed solid", () => {
  const block = { ...one(), volumes: [createVolume({ name: "fog", class: "density", size: [10, 10, 10], origin: [0, 0, 0], voxelSize: 0.1, data: new Float32Array(1000).fill(1) })] };
  const { volume } = solid(convertVolume(block, { to: "distance" }));
  assert.ok(Math.abs(volume - 1) < 0.06, `${volume}`);
});

test("the threshold moves the surface, and nothing above it leaves an empty volume", () => {
  const fog = convertVolume(one(), { to: "density", falloff: 0.4 });
  const { volume } = solid(convertVolume(fog, { to: "distance", threshold: 0.75 }));
  assert.ok(Math.abs(volume / ballVolume(0.9) - 1) < 0.02);
  assert.equal(volumeToMesh(convertVolume(fog, { to: "distance", threshold: 2 })).primitiveCount, 0);
});

test("conversion shares what it does not change, and names and values are checked", () => {
  const start = one();
  assert.equal(convertVolume(start, { to: "distance" }), start);
  assert.throws(() => convertVolume(start, { name: "heat" }), /no volume is named "heat"/);
  assert.throws(() => convertVolume(start, { to: "distance", threshold: 0 }), /threshold/);
  assert.throws(() => convertVolume(start, { falloff: -1 }), /falloff/);
  const fog = convertVolume(start, { to: "density" });
  for (const refuse of [() => smoothVolume(fog), () => combineVolumes(start, fog)]) assert.throws(refuse, /cascade\.geo\.ConvertVolume/);
});

test("one point is a sphere of the right size, melted or not", () => {
  for (const blend of [0, 0.5]) {
    const result = one({ blend });
    assert.ok(worst(only(result), ball, (d) => Math.abs(d) < 1.5 * only(result).voxelSize) < 0.01);
    assert.ok(Math.abs(solid(result).volume / ballVolume(1) - 1) < 0.01);
  }
  const fog = only(one({ output: "density" }));
  assert.deepEqual([fog.name, fog.class], ["density", "density"]);
  assert.ok(worst(fog, (p) => Math.min(1, Math.max(0, 0.5 - ball(p) / fog.voxelSize / 2))) * fog.voxelSize < 0.01);
});

test("points far apart stay apart; near ones melt into one and keep their far sides", () => {
  assert.equal(solid(pointsToVolume(points([[-2, 0, 0], [2, 0, 0]]), { radius: 1, blend: 0.5 })).parts.length, 2);
  const pair = points([[-1.05, 0, 0], [1.05, 0, 0]]);
  assert.equal(solid(pointsToVolume(pair, { radius: 1 })).parts.length, 2);
  const melted = pointsToVolume(pair, { radius: 1, blend: 0.5, divisions: 80 });
  assert.equal(solid(melted).parts.length, 1);
  const sphere = ([x, y, z]) => Math.hypot(Math.abs(x) - 1.05, y, z) - 1;
  assert.ok(worst(only(melted), sphere, (d, p) => Math.abs(d) < 0.05 && Math.abs(p[0]) > 1.05) < 0.01, "the far sides moved");
  // The join is part of a ring: half a unit from the circle where the grown spheres meet.
  const ring = Math.sqrt(1.5 ** 2 - 1.05 ** 2);
  const join = ([x, y, z]) => 0.5 - Math.hypot(x, Math.hypot(y, z) - ring);
  assert.ok(worst(only(melted), join, (d, [x, y, z]) => Math.abs(d) < 0.03 && Math.hypot(y, z) < ring - Math.abs(x) * (ring / 1.05)) < 0.05, "the join is not round");
});

test("neither the order of the points nor repeats change a sample", () => {
  const shuffled = cloud.map((p, i) => [Math.sin(i * 77.7), p]).sort((a, b) => a[0] - b[0]).map(([, p]) => p);
  for (const blend of [0, 0.15]) {
    const want = only(pointsToVolume(points(cloud), { radius: 0.1, blend, divisions: 40 }));
    for (const list of [shuffled, [...cloud, ...shuffled, ...cloud]])
      assert.deepEqual(only(pointsToVolume(points(list), { radius: 0.1, blend, divisions: 40 })), want);
  }
});

test("a melted cloud is a closed solid that holds the plain one", () => {
  const [plain, melted] = [0, 0.15].map((blend) => pointsToVolume(points(cloud), { radius: 0.1, blend, divisions: 40 }));
  // Inside stays inside. How deep is measured, not exact, in both, so it is not compared.
  assert.ok(only(plain).data.every((value, at) => value > only(plain).voxelSize || only(melted).data[at] <= Math.max(0, value) + 1e-6));
  assert.ok(solid(melted).volume > solid(plain).volume);
  assert.ok(analyseMesh(volumeToMesh(melted)).solid);
});

test("pscale sizes each point, and 0 leaves one out", () => {
  const { volume, parts } = solid(pointsToVolume(points([[0, 0, 0], [3, 0, 0], [9, 0, 0]], { pscale: [1, 0.5, 0] }), { radius: 1, divisions: 100 }));
  assert.equal(parts.length, 2);
  assert.ok(Math.abs(volume / (ballVolume(1) + ballVolume(0.5)) - 1) < 0.01);
  assert.throws(() => pointsToVolume(points([[0, 0, 0]], { pscale: [-1] })), /pscale of -1/);
});

test("2D points lie at z = 0, no points give empty 3D geometry, and detail stays", () => {
  const { origin, size, voxelSize } = only(pointsToVolume(points([[1, 2]], { size: 2 }), { radius: 1 }));
  [1, 2, 0].forEach((want, axis) => assert.ok(Math.abs(origin[axis] + ((size[axis] - 1) / 2) * voxelSize - want) < 1e-9));
  const detail = { frame: 7 };
  const none = pointsToVolume(points([], { size: 2, detail }));
  assert.deepEqual([none.pointCount, none.primitiveCount, none.volumes, none.point.P.size], [0, 0, undefined, 3]);
  for (const result of [none, pointsToVolume(points([[0, 0, 0]], { detail }))]) assert.equal(result.detail.frame, 7);
});

test("a sphere under one voxel is refused, and one of exactly a voxel holds together", () => {
  assert.throws(() => pointsToVolume(points([[0, 0, 0], [9, 0, 0]]), { radius: 0.05, divisions: 64 }), /2 of 2 points have a radius under one voxel .* voxel size of at most 0\.05/);
  for (let n = 0; n < 40; n += 1)
    assert.equal(solid(pointsToVolume(points([[random(), random(), random()]]), { radius: 0.1, voxelSize: 0.1 })).parts.length, 1);
});
