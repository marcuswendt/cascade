/** Growing, shrinking, closing, opening and hollowing a distance volume. */
import assert from "node:assert/strict";
import test from "node:test";

import { reshapeVolume, smoothVolume } from "../dist/geometry/index.js";
import { VOXEL, sphere, box, turned, field, near, held, at } from "./distanceFixtures.mjs";
import { geometryOf } from "./volumeFixtures.mjs";

const reshape = (volume, options) => reshapeVolume(geometryOf([volume]), options).volumes[0];
const smooth = (volume, radius) => smoothVolume(geometryOf([volume]), { radius }).volumes[0];
const isEmpty = (volume) => volume.data.every((value) => value >= 0);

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
