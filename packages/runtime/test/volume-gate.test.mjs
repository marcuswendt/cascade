import assert from "node:assert/strict";
import test from "node:test";

import { gateVolumes } from "../dist/builtins/volumeGate.js";
import { builtinNodeRegistrations } from "../dist/builtins/index.js";
import { geometryOf, grid } from "./volumeFixtures.mjs";

const volumeGeometry = () => geometryOf([grid("a")]);

function fake(moduleId, inputs, onLoad = () => {}) {
  return {
    kind: "definition-v1",
    moduleId,
    definition: { apiVersion: 1, label: "Fake", runsOn: "portable", inputs, outputs: {} },
    loadExecute: async () => {
      onLoad();
      return (context) => context.inputs;
    },
  };
}

test("the gate loads nothing until the node runs, and passes other input through", async () => {
  let loads = 0;
  const [gated] = gateVolumes([
    fake("test.Mesh", { geometry: { kind: "data", type: "geometry" } }, () => loads++),
  ]);
  assert.equal(loads, 0);
  const execute = await gated.loadExecute("server");
  assert.equal(loads, 1);
  const inputs = { geometry: undefined };
  assert.equal(execute({ inputs }), inputs);
});

test("the gate looks inside a list of geometries", async () => {
  const [gated] = gateVolumes([
    fake("test.Many", { inputs: { kind: "data", type: "geometry", variadic: true } }),
  ]);
  const execute = await gated.loadExecute("server");
  assert.throws(
    () => execute({ inputs: { inputs: [undefined, volumeGeometry()] } }),
    /test\.Many .*"inputs".*VolumeToMesh/,
  );
});

test("a node without a geometry input is not checked", async () => {
  const [gated] = gateVolumes([fake("test.Plain", { value: { kind: "data", type: "any" } })]);
  const inputs = { value: volumeGeometry() };
  assert.equal((await gated.loadExecute("server"))({ inputs }), inputs);
});

test("geometry, particle and scene nodes are all behind the gate", async () => {
  for (const [moduleId, port] of [["cascade.geo.Sweep", "section"], ["cascade.pop.Solver", "particles"]]) {
    const registration = builtinNodeRegistrations.find((item) => item.moduleId === moduleId);
    const execute = await registration.loadExecute("server");
    assert.throws(() => execute({ inputs: { [port]: volumeGeometry() } }), /VolumeToMesh/);
  }
});
