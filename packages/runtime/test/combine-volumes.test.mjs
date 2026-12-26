import assert from "node:assert/strict";
import test from "node:test";
import { createGeometry, createVolume, emptyGeometry, PRIMITIVE_KINDS } from "@cascade/contracts";
import { combineVolumes } from "../dist/geometry/index.js";

const H = 1 / 32;
const [c, s, d, e] = [Math.cos(0.5), Math.sin(0.5), Math.cos(0.3), Math.sin(0.3)];
const TURNED = [c * d, s, c * e, -s * d, c, -s * e, -e, 0, d];
const PLAIN = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const away = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
const place = ({ origin, axes, voxelSize }, cell) => origin.map((v, i) => v + voxelSize * (cell[0] * axes[i] + cell[1] * axes[3 + i] + cell[2] * axes[6 + i]));

/** A ball's exact distances. Its centre sample is on the shared lattice, so equal voxel sizes match. */
function ball(center, radius, { h = H, axes = PLAIN, name = "distance", kind = "distance" } = {}) {
  const m = Math.ceil(radius / h) + 3, n = 2 * m + 1;
  const frame = { origin: center.map((v) => Math.round(v / h) * h), axes, voxelSize: h };
  frame.origin = place(frame, [-m, -m, -m]);
  const data = Float32Array.from({ length: n ** 3 }, (_, at) => {
    const value = away(place(frame, [at % n, Math.floor(at / n) % n, Math.floor(at / n / n)]), center) - radius;
    return kind === "distance" ? value : Math.max(0, -value);
  });
  return createVolume({ name, class: kind, size: [n, n, n], ...frame, data });
}
const geo = (...volumes) => createGeometry({
  ...emptyGeometry(3),
  topology: {
    vertexPoints: new Int32Array(0), offsets: new Int32Array(volumes.length + 1),
    kinds: new Uint8Array(volumes.length).fill(PRIMITIVE_KINDS.indexOf("volume")), closed: new Uint8Array(volumes.length),
  },
  primitiveCount: volumes.length, volumes,
});
const run = (a, b, options) => combineVolumes(geo(...a), geo(...b), options).volumes[0];
/** The largest error in voxels against `want`, beside the surface, where `where` allows. */
function worst(volume, want, where = () => true) {
  const [a, b] = volume.size;
  let most = 0, seen = 0;
  volume.data.forEach((value, at) => {
    const p = place(volume, [at % a, Math.floor(at / a) % b, Math.floor(at / a / b)]);
    if (Math.abs(want(p)) > 1.4 * volume.voxelSize || !where(p)) return;
    seen += 1;
    most = Math.max(most, Math.abs(value - want(p)) / volume.voxelSize);
  });
  assert.ok(seen > 100, `only ${seen} samples were compared`);
  return most;
}
const A = [0, 0, 0], B = [0.4, 0.2, 0.1];
const inA = (p) => away(p, A) - 0.5, inB = (p) => away(p, B) - 0.4;
const EXACT = {
  union: (p) => Math.min(inA(p), inB(p)),
  intersect: (p) => Math.max(inA(p), inB(p)),
  subtract: (p) => Math.max(inA(p), -inB(p)),
};

for (const [label, options] of Object.entries({ matching: {}, turned: { axes: TURNED }, coarser: { h: 2 * H }, finer: { h: H / 1.5 } }))
  test(`hard joins of two spheres are exact: ${label}`, () => {
    for (const [operation, want] of Object.entries(EXACT)) {
      const result = run([ball(A, 0.5)], [ball(B, 0.4, options)], { operation });
      assert.equal(result.voxelSize, Math.min(H, options.h ?? H));
      // Away from the cut edge, where both surfaces are near.
      const error = worst(result, want, (p) => Math.abs(inA(p)) + Math.abs(inB(p)) > 4 * H);
      assert.ok(error < 0.03, `${operation}: ${error} voxels`);
    }
  });

test("a blend rounds the join only, and A and B may be swapped", () => {
  const [a, b] = [ball(A, 0.5), ball(B, 0.4)];
  const blend = 0.2, soft = run([a], [b], { blend }), swapped = run([b], [a], { blend });
  assert.deepEqual(soft.data, swapped.data);
  assert.ok(worst(soft, EXACT.union, (p) => Math.abs(inA(p) - inB(p)) > blend) < 1e-3);
  assert.ok(worst(soft, EXACT.union) > 0.3, "nothing was blended");
});

test("solids further apart than the blend do not change", () => {
  const far = [1.2, 0, 0];
  // The gap is 0.3, less the 1.4 voxels compared on each side.
  const result = run([ball(A, 0.5)], [ball(far, 0.4)], { blend: 0.2 });
  assert.ok(worst(result, (p) => Math.min(inA(p), away(p, far) - 0.4)) < 1e-3);
});

test("a solid far outside the other's grid", () => {
  const a = ball(A, 0.3), far = [3, 0, 0], b = ball(far, 0.2);
  assert.ok(worst(run([a], [b]), (p) => Math.min(away(p, A) - 0.3, away(p, far) - 0.2)) < 1e-3);
  assert.ok(worst(run([a], [b], { operation: "subtract", blend: 0.1 }), (p) => away(p, A) - 0.3) < 1e-3);
  assert.ok(run([a], [b], { operation: "intersect" }).data.every((value) => value > 0));
});

test("several volumes on a side are united", () => {
  const cutters = [ball([0.5, 0, 0], 0.2), ball([-0.5, 0, 0], 0.2)];
  const want = (p) => Math.max(inA(p), 0.2 - Math.min(away(p, [0.5, 0, 0]), away(p, [-0.5, 0, 0])));
  const edge = (p) => Math.abs(inA(p)) + Math.abs(Math.min(away(p, [0.5, 0, 0]), away(p, [-0.5, 0, 0])) - 0.2) > 4 * H;
  assert.ok(worst(run([ball(A, 0.5)], cutters, { operation: "subtract" }), want, edge) < 0.03);
});

test("an empty side, and a solid cut away entirely", () => {
  const a = ball(A, 0.3);
  for (const operation of ["union", "subtract"]) assert.equal(run([a], [], { operation }), a);
  assert.deepEqual(run([], [a]).data, a.data);
  for (const result of [run([a], [], { operation: "intersect" }), run([], [a], { operation: "subtract" }), run([a], [ball(A, 0.5)], { operation: "subtract" })])
    assert.ok(result.data.every((value) => value > 0));
});

test("densities, bad blends and missing names are refused, and other volumes kept", () => {
  const a = ball(A, 0.3), fog = ball(A, 0.3, { name: "smoke", kind: "density" });
  assert.throws(() => run([a], [fog]), /VolumeCombine works on distance volumes, and "smoke" is a density volume/);
  assert.throws(() => run([a], [a], { blend: -1 }), /blend/);
  assert.throws(() => run([a], [a], { name: "none" }), /no volume is named "none"/);
  assert.throws(() => run([a], [ball([1e4, 0, 0], 0.3)]), /too-large/);
  const names = combineVolumes(geo(fog, a), geo(a), { name: "distance" }).volumes.map(({ name }) => name);
  assert.deepEqual(names, ["smoke", "distance"]);
});
