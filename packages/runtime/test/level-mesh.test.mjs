/** The volume mesher: a closed, manifold, outward solid from any grid at all, with well-shaped triangles. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createVolume } from "@cascade/contracts";
import { analyseMesh, boxGeometry, emptyGeometry, meshToVolume, sphereGeometry, torusGeometry, volumeToMesh } from "../dist/geometry/index.js";

const holding = (size, value, parts = {}) => {
  const data = new Float32Array(size[0] * size[1] * size[2]);
  for (let at = 0; at < data.length; at += 1)
    data[at] = value(at % size[0], Math.floor(at / size[0]) % size[1], Math.floor(at / size[0] / size[1]));
  const volume = createVolume({ name: "grid", class: "distance", size, origin: [0, 0, 0], voxelSize: 1, data, ...parts });
  const source = meshToVolume(boxGeometry({ size: [1, 1, 1] }), { divisions: 1 });
  return { ...source, volumes: [volume] };
};

/** Faces around each point must be one closed fan; analyseMesh looks at edges only. */
function pinchedPoints({ topology: { vertexPoints }, pointCount }) {
  const next = new Map();
  const faces = new Int32Array(pointCount);
  const start = new Int32Array(pointCount);
  for (let at = 0; at < vertexPoints.length; at += 3)
    for (let corner = 0; corner < 3; corner += 1) {
      const point = vertexPoints[at + corner], to = vertexPoints[at + (corner + 1) % 3];
      next.set(point * pointCount + to, vertexPoints[at + (corner + 2) % 3]);
      faces[point] += 1;
      start[point] = to;
    }
  let pinched = 0;
  for (let point = 0; point < pointCount; point += 1) {
    let around = 0, to = start[point];
    do { to = next.get(point * pointCount + to); around += 1; } while (to !== undefined && to !== start[point] && around <= faces[point]);
    if (around !== faces[point]) pinched += 1; // An unused point fails too.
  }
  return pinched;
}

function check(mesh, label) {
  const analysis = analyseMesh(mesh);
  assert.deepEqual(analysis.problems.map(({ message }) => message), [], label);
  assert.ok(analysis.solid && analysis.winding === "outward", label);
  return analysis;
}

function smallestAngle(mesh) {
  const P = mesh.point.P.data, T = mesh.topology.vertexPoints;
  const long = (a, b) => Math.hypot(P[3 * a] - P[3 * b], P[3 * a + 1] - P[3 * b + 1], P[3 * a + 2] - P[3 * b + 2]);
  let least = 180;
  for (let at = 0; at < T.length; at += 3) {
    const [a, b, c] = [long(T[at], T[at + 1]), long(T[at + 1], T[at + 2]), long(T[at + 2], T[at])].sort((p, q) => p - q);
    least = Math.min(least, Math.acos((b * b + c * c - a * a) / (2 * b * c)) * 180 / Math.PI);
  }
  return least;
}

let seed = 7;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const NOISE = {
  noise: () => random() - 0.5,
  "mostly inside": () => random() - 0.9,
  "steps of -1, 0 and 1": () => Math.floor(random() * 3) - 1,
  "many samples at the level": () => (random() < 0.5 ? 0 : random() - 0.6),
  "values very near the level": () => (random() - 0.5) * (random() < 0.5 ? 1e-3 : 1),
  "huge steps": () => (random() < 0.5 ? -1e-30 : 1e30),
  "lone samples": () => (random() < 0.03 ? -random() : random()),
  "a thin sheet": (i) => (i === 3 ? -1e-4 * random() : 3 * random()),
};
for (const [name, value] of Object.entries(NOISE))
  test(`always a solid: ${name}`, () => {
    for (let run = 0; run < 60; run += 1) {
      const size = [0, 1, 2].map(() => 1 + Math.floor(random() * 9));
      const source = holding(size, value);
      const mesh = volumeToMesh(source);
      const label = `${name}, run ${run}, ${size.join("x")}`;
      if (!mesh.primitiveCount) {
        assert.ok(source.volumes[0].data.every((sample) => sample >= 0), label);
        continue;
      }
      check(mesh, label);
      assert.equal(pinchedPoints(mesh), 0, label);
    }
  });

test("solids that touch at an edge, a corner or every corner stay sound", () => {
  const shapes = {
    edge: (i, j) => ((i < 3) === (j < 3) ? -1 : 1),
    corner: (i, j, k) => ((i < 3) === (j < 3) && (j < 3) === (k < 3) ? -1 : 1),
    checkerboard: (i, j, k) => ((i + j + k) & 1 ? 1 : -1),
    "exact edge": (i, j) => ((i < 3) === (j < 3) ? -1 : 0),
    "one sample": (i, j, k) => (i === 3 && j === 3 && k === 3 ? -1 : 1),
    "one sample among zeros": (i, j, k) => (i === 3 && j === 3 && k === 3 ? -1 : 0),
  };
  for (const [name, value] of Object.entries(shapes)) {
    const mesh = volumeToMesh(holding([6, 6, 6], value));
    check(mesh, name);
    assert.equal(pinchedPoints(mesh), 0, name);
  }
});

test("a box of any size, flat sides exact", () => {
  // Manifold's level set ran out of memory at 120, 128, 160 and 200. The sides lie between samples, tight in the grid.
  for (const divisions of [100, 120, 128, 160, 200, 240]) {
    const middle = (divisions + 3) / 2, half = divisions / 2;
    const row = Float64Array.from({ length: divisions + 4 }, (_, i) => Math.abs(i - middle) - half);
    const mesh = volumeToMesh(holding([row.length, row.length, row.length], (i, j, k) => Math.max(row[i], row[j], row[k])));
    const { volume, bounds, parts } = check(mesh, `${divisions}`);
    assert.equal(parts.length, 1);
    assert.ok(volume / divisions ** 3 > 0.9998 && volume / divisions ** 3 < 1 + 1e-9, `${divisions}: ${volume}`);
    assert.deepEqual([bounds.min, bounds.max], [[1.5, 1.5, 1.5], [divisions + 1.5, divisions + 1.5, divisions + 1.5]]);
  }
});

test("as good as Manifold's level set: angles, count, volume and distance", () => {
  const ring = volumeToMesh(meshToVolume(torusGeometry({ rows: 48, columns: 96 }), { divisions: 64 }));
  assert.equal(check(ring, "torus").parts.length, 1);
  assert.ok(ring.primitiveCount <= 46_736, `${ring.primitiveCount} triangles`);
  assert.ok(smallestAngle(ring) > 15, `${smallestAngle(ring)} degrees`);

  const source = sphereGeometry({ radius: [1, 1, 1], rows: 64, columns: 128 });
  const grid = meshToVolume(source, { divisions: 64 });
  const ball = volumeToMesh(grid);
  assert.ok(smallestAngle(ball) > 12.9, `${smallestAngle(ball)} degrees`);
  const off = check(ball, "sphere").volume / analyseMesh(source).volume - 1;
  assert.ok(Math.abs(off) < 0.00065, `volume off by ${off}`);
  const P = ball.point.P.data;
  let worst = 0;
  for (let at = 0; at < P.length; at += 3) worst = Math.max(worst, Math.abs(Math.hypot(P[at], P[at + 1], P[at + 2]) - 1));
  assert.ok(worst / grid.volumes[0].voxelSize < 0.029, `${worst / grid.volumes[0].voxelSize} voxels off`);
});

test("nothing inside gives an empty geometry", () => {
  const mesh = volumeToMesh(holding([3, 3, 3], () => 0));
  assert.deepEqual([mesh.pointCount, mesh.primitiveCount], [emptyGeometry(3).pointCount, 0]);
});
