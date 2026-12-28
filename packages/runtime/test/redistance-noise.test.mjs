/** Redistancing fields that are no distance at all. */
import assert from "node:assert/strict";
import test from "node:test";

import { redistance } from "../dist/geometry/distanceGrid.js";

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
