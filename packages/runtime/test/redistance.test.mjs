/** A wrong field becomes a distance field. The noise is in redistance-noise.test.mjs, to run beside this. */
import assert from "node:assert/strict";
import test from "node:test";

import { redistance } from "../dist/geometry/distanceGrid.js";
import { VOXEL, sphere, box, turned, field, near } from "./distanceFixtures.mjs";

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
