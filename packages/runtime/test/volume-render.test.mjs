import assert from "node:assert/strict";
import test from "node:test";

import { CAMERA_DEFAULTS } from "@cascade/contracts";

import { builtinNodeRegistrations } from "../dist/builtins/index.js";
import { geometryOf, grid } from "./volumeFixtures.mjs";

const registration = builtinNodeRegistrations.find((item) => item.moduleId === "cascade.geo.Render");
const execute = await registration.loadExecute("server");

/** A canvas that only notes what was drawn on it. */
function surface(calls) {
  const context = new Proxy({}, {
    get: (target, name) => target[name] ?? ((...args) => {
      calls.push([name, ...args]);
      return { data: new Uint8ClampedArray(64 * 64 * 4) };
    }),
  });
  return class {
    constructor(width, height) { Object.assign(this, { width, height }); }
    getContext() { return context; }
    async convertToBlob() { return new Blob([new Uint8Array(1)]); }
  };
}

/** Run the Render node on a geometry and return its drawing calls. */
async function render(geometry) {
  const calls = [];
  const outputs = {};
  globalThis.OffscreenCanvas = surface(calls);
  try {
    await execute({
      inputs: { scene: geometry, camera: { ...CAMERA_DEFAULTS, translate: [0, 0, 10] } },
      props: {
        size: [64, 64], background: [0, 0, 0, 0], stroke: [1, 1, 1, 1], strokeWidth: 1,
        opacity: 1, pointRadius: 2, drawPoints: true, fill: [1, 1, 1, 1], filename: "a.png",
      },
      capabilities: { assets: { write: async () => ({ path: "a.png" }) } },
      outputs: Object.fromEntries(["asset", "image"].map((name) => [name, { set: (value) => (outputs[name] = value) }])),
    });
  } finally {
    delete globalThis.OffscreenCanvas;
  }
  assert.deepEqual(outputs.image.size, [64, 64]);
  return calls;
}

test("Render gives an empty picture for geometry holding only volumes", async () => {
  assert.deepEqual(await render(geometryOf([grid("a")])), []);
});

test("Render skips a volume and draws the rest", async () => {
  const drawn = await render(geometryOf([0]));
  assert.ok(drawn.some(([name]) => name === "stroke"));
  const mixed = await render(geometryOf([grid("a"), 0, grid("bb")]));
  assert.deepEqual(mixed, drawn);
});
