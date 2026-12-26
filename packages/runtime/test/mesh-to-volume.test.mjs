import assert from "node:assert/strict";
import test from "node:test";

import {
  boxGeometry, clipGeometry, deleteElements, mergeGeometries, meshToVolume, sphereGeometry, torusGeometry, transformGeometry,
} from "../dist/geometry/index.js";
import { surfaceSearch } from "../dist/geometry/surface.js";

/** Calls `visit(value, position, index)` for every sample, in grid order. */
function eachSample({ size, origin, voxelSize, data }, visit) {
  let index = 0;
  for (let k = 0; k < size[2]; k += 1)
    for (let j = 0; j < size[1]; j += 1)
      for (let i = 0; i < size[0]; i += 1, index += 1)
        visit(data[index], [i, j, k].map((step, axis) => origin[axis] + step * voxelSize), index);
}

const boxDistance = (half, centre = [0, 0, 0]) => (at) => {
  const q = at.map((value, axis) => Math.abs(value - centre[axis]) - half[axis]);
  return Math.hypot(...q.map((value) => Math.max(value, 0))) + Math.min(Math.max(...q), 0);
};

/** The largest error over the grid, and how many signs are wrong away from the surface. */
function compare(volume, exact, slack) {
  let worst = 0, flipped = 0;
  eachSample(volume, (value, at) => {
    const wanted = exact(at);
    worst = Math.max(worst, Math.abs(value - wanted));
    if (Math.abs(wanted) > slack && value < 0 !== wanted < 0) flipped += 1;
  });
  return { worst, flipped };
}

const move = (geometry, [x, y, z], scale = 1) => transformGeometry(geometry, [scale, 0, 0, 0, 0, scale, 0, 0, 0, 0, scale, 0, x, y, z, 1]);

test("a box gives the exact distance at every sample", () => {
  const { volumes: [volume] } = meshToVolume(boxGeometry({ size: [2, 1, 0.6] }), { divisions: 40 });
  assert.equal(volume.class, "distance");
  assert.equal(volume.name, "distance");
  assert.deepEqual([...volume.size], [46, 26, 18]);
  assert.ok(Math.abs(volume.voxelSize - 0.05) < 1e-12);
  const { worst, flipped } = compare(volume, boxDistance([1, 0.5, 0.3]), 1e-6);
  assert.ok(worst < 1e-6, `worst ${worst}`);
  assert.equal(flipped, 0);
});

test("a sphere is within its facets of the exact distance", () => {
  const { volumes: [volume] } = meshToVolume(sphereGeometry({ radius: [1, 1, 1], rows: 64, columns: 128 }), { divisions: 48 });
  // Its flat faces lie up to 0.0006 inside the round one; the sweep adds up to 0.3 voxels away from it.
  const { worst, flipped } = compare(volume, (at) => Math.hypot(...at) - 1, 0.001);
  assert.ok(worst < 0.3 * volume.voxelSize, `worst ${worst}`);
  assert.equal(flipped, 0);
});

test("the sweep stays close to an exact search of every triangle", () => {
  const torus = torusGeometry({ rows: 24, columns: 48 });
  const search = surfaceSearch(torus);
  for (const divisions of [24, 48]) {
    const { volumes: [volume] } = meshToVolume(torus, { divisions });
    let worst = 0;
    eachSample(volume, (value, at) => {
      const exact = search.nearest(at).distance;
      const off = Math.abs(Math.abs(value) - exact) / volume.voxelSize;
      if (exact < volume.voxelSize) assert.ok(off < 1e-5, `${off} voxels off beside the surface`);
      worst = Math.max(worst, off);
    });
    assert.ok(worst < 0.35, `${worst} voxels off`);
  }
});

test("a torus has its hole outside", () => {
  const { volumes: [volume] } = meshToVolume(torusGeometry({ rows: 48, columns: 96 }), { divisions: 48 });
  let middle;
  eachSample(volume, (value, at) => {
    const from = Math.hypot(...at);
    if (!middle || from < middle.from) middle = { from, value };
  });
  assert.ok(middle.value > 0.1, `the middle of the hole is ${middle.value}`);
});

test("rows through edges and corners never flip the sign", () => {
  // An odd size puts samples on the box's diagonals, its middle edges and its poles.
  for (const divisions of [7, 8, 31, 32])
    for (const solid of [boxGeometry({ size: [2, 2, 2], divisions: [4, 4, 4] }), sphereGeometry({ radius: [1, 1, 1], rows: 8, columns: 8 })]) {
      const { volumes: [volume] } = meshToVolume(solid, { divisions });
      const [nx, ny] = volume.size;
      let inside = 0;
      eachSample(volume, (value, at, index) => {
        if (value < 0) {
          inside += 1;
          assert.ok(Math.hypot(...at) < 1.75 && at.every((side) => Math.abs(side) < 1.0001), `inside at ${at}`);
        }
        // A leak is a run of one sign the surface does not explain: neighbours differ by at most a voxel.
        for (const step of [1, nx, nx * ny])
          if (volume.data[index + step] !== undefined && (index + step) % nx !== 0 && value < 0 !== volume.data[index + step] < 0 && step === 1)
            assert.ok(Math.abs(value) + Math.abs(volume.data[index + step]) <= volume.voxelSize * 1.0001);
      });
      assert.ok(inside > 0);
    }
});

test("samples exactly on edges and corners of the mesh keep the right side", () => {
  // Voxel size mode puts samples at odd multiples of half a voxel, so this box's planes, edges
  // and corners, and the lines its faces are cut along, all run through samples.
  const { volumes: [volume] } = meshToVolume(boxGeometry({ size: [1.5, 1.5, 1.5], divisions: [3, 3, 3] }), { voxelSize: 0.5 });
  const { worst, flipped } = compare(volume, boxDistance([0.75, 0.75, 0.75]), 1e-9);
  assert.ok(worst < 1e-6, `worst ${worst}`);
  assert.equal(flipped, 0);
});

test("a solid far from the origin and a very small one lose nothing", () => {
  const far = [1e6, -2e6, 3e6];
  const away = meshToVolume(move(boxGeometry({ size: [2, 2, 2] }), far), { divisions: 20 }).volumes[0];
  const distant = compare(away, boxDistance([1, 1, 1], far), 1e-6);
  assert.ok(distant.worst < 1e-6, `worst ${distant.worst}`);
  assert.equal(distant.flipped, 0);

  const small = meshToVolume(move(boxGeometry({ size: [2, 2, 2] }), [0, 0, 0], 1e-6), { divisions: 20 }).volumes[0];
  const tiny = compare(small, boxDistance([1e-6, 1e-6, 1e-6]), 1e-12);
  assert.ok(tiny.worst < 1e-12, `worst ${tiny.worst}`);
  assert.equal(tiny.flipped, 0);
});

test("overlapping parts are inside once and hollows are outside", () => {
  const pair = mergeGeometries([boxGeometry({ size: [2, 2, 2] }), move(boxGeometry({ size: [2, 2, 2] }), [1, 0, 0])]);
  eachSample(meshToVolume(pair, { divisions: 30 }).volumes[0], (value, at) => {
    const wanted = Math.min(boxDistance([1, 1, 1])(at), boxDistance([1, 1, 1], [1, 0, 0])(at));
    assert.equal(value < 0, wanted < 0, `at ${at}`);
  });
  const shell = mergeGeometries([boxGeometry({ size: [2, 2, 2] }), turnedInsideOut(boxGeometry({ size: [1, 1, 1] }))]);
  eachSample(meshToVolume(shell, { divisions: 20 }).volumes[0], (value, at) => {
    const wanted = Math.max(boxDistance([1, 1, 1])(at), -boxDistance([0.5, 0.5, 0.5])(at));
    assert.ok(Math.abs(value - wanted) < 1e-6, `at ${at}: ${value}, not ${wanted}`);
  });
});

/** The same faces with their corners in the other order. */
function turnedInsideOut(geometry) {
  const { offsets, vertexPoints } = geometry.topology;
  const turned = Int32Array.from(vertexPoints);
  for (let face = 0; face < geometry.primitiveCount; face += 1) turned.subarray(offsets[face], offsets[face + 1]).reverse();
  return { ...geometry, topology: { ...geometry.topology, vertexPoints: turned } };
}

test("a density volume is full inside, empty outside and a half at the surface", () => {
  const { volumes: [volume] } = meshToVolume(boxGeometry({ size: [2, 2, 2] }), { divisions: 20, output: "density" });
  assert.equal(volume.class, "density");
  assert.equal(volume.name, "density");
  const exact = boxDistance([1, 1, 1]);
  eachSample(volume, (value, at) => {
    assert.ok(Math.abs(value - Math.min(1, Math.max(0, 0.5 - exact(at) / (2 * volume.voxelSize)))) < 1e-5);
  });
});

test("one voxel size gives grids on one lattice", () => {
  const options = { voxelSize: 0.1, name: "body" };
  const one = meshToVolume(boxGeometry({ size: [1, 1, 1] }), options).volumes[0];
  const other = meshToVolume(move(boxGeometry({ size: [1, 1, 1] }), [0.537, 0, 0]), options).volumes[0];
  assert.equal(one.name, "body");
  const steps = (other.origin[0] - one.origin[0]) / 0.1;
  assert.ok(Math.abs(steps - Math.round(steps)) < 1e-9);
});

test("a mesh that is not a solid is refused, and so is a grid that is too large", () => {
  const box = boxGeometry({ size: [1, 1, 1] });
  assert.throws(() => meshToVolume(clipGeometry(box, { direction: [0, 1, 0], keep: "below" })), /MeshToVolume's input is not a closed solid\. .*open edge/);
  assert.throws(() => meshToVolume(deleteElements(box, "primitive", Uint8Array.from({ length: box.primitiveCount }, (_, face) => (face ? 0 : 1)))), /not a closed solid/);
  assert.throws(() => meshToVolume(turnedInsideOut(box)), /inside out/);
  assert.throws(() => meshToVolume(box, { voxelSize: 0.0001 }), /volume-too-large.*a voxel size of 0\.0\d+ would fit/);
  assert.throws(() => meshToVolume(box, { voxelSize: 1e-300 }), /volume-too-large/);
  assert.throws(() => meshToVolume(box, { voxelSize: 0 }), /Voxel Size must be above zero/);
  assert.throws(() => meshToVolume(box, { divisions: 0 }), /Divisions/);
  assert.throws(() => meshToVolume(box, { padding: 0 }), /Padding/);
});
