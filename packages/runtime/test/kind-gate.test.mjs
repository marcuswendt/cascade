import assert from "node:assert/strict";
import test from "node:test";

import { gateKinds } from "../dist/builtins/kindGate.js";
import { builtinNodeRegistrations } from "../dist/builtins/index.js";
import { copy, geometryOf, grid, packedGeometry, solid } from "./packedFixtures.mjs";

const volumeGeometry = () => geometryOf([grid("a")]);
const packed = () => packedGeometry([copy(solid)]);
const sceneOf = (...geometry) => ({ geometry, camera: null, lights: [] });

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
  const [gated] = gateKinds([
    fake("test.Mesh", { geometry: { kind: "data", type: "geometry" } }, () => loads++),
  ]);
  assert.equal(loads, 0);
  const execute = await gated.loadExecute("server");
  assert.equal(loads, 1);
  const inputs = { geometry: undefined };
  assert.equal(execute({ inputs }), inputs);
});

test("the gate looks inside a list of geometries", async () => {
  const [gated] = gateKinds([
    fake("test.Many", { inputs: { kind: "data", type: "geometry", variadic: true } }),
  ]);
  const execute = await gated.loadExecute("server");
  assert.throws(
    () => execute({ inputs: { inputs: [undefined, volumeGeometry()] } }),
    /test\.Many .*"inputs".*VolumeToMesh/,
  );
});

test("a new node refuses both kinds, in a scene as well as bare", async () => {
  const [gated] = gateKinds([
    fake("test.New", { geometry: { kind: "data", type: "geometry" }, scene: { kind: "data", type: "scene" } }),
  ]);
  const execute = await gated.loadExecute("server");
  for (const [value, message] of [[volumeGeometry(), /a volume .*VolumeToMesh/], [packed(), /packed copies .*Unpack/]]) {
    assert.throws(() => execute({ inputs: { geometry: value } }), message);
    assert.throws(() => execute({ inputs: { scene: value } }), message);
    assert.throws(() => execute({ inputs: { scene: sceneOf(packedGeometry([0]), value) } }), message);
  }
  const inputs = { geometry: packedGeometry([0]), scene: sceneOf(packedGeometry([0])) };
  assert.equal(execute({ inputs }), inputs);
});

test("Render takes a scene holding a volume, and not one holding packed copies", async () => {
  const [gated] = gateKinds([fake("cascade.geo.Render", { scene: { kind: "data", type: "scene" } })]);
  const execute = await gated.loadExecute("server");
  const inputs = { scene: sceneOf(volumeGeometry()) };
  assert.equal(execute({ inputs }), inputs);
  assert.throws(() => execute({ inputs: { scene: sceneOf(volumeGeometry(), packed()) } }), /packed copies/);
});

test("a node can carry a kind on one input and refuse it on another", async () => {
  const port = { kind: "data", type: "geometry" };
  const [gated] = gateKinds([fake("cascade.geo.CopyToPoints", { source: port, target: port })]);
  const execute = await gated.loadExecute("server");
  const inputs = { source: packed(), target: packedGeometry([0]) };
  assert.equal(execute({ inputs }), inputs);
  assert.throws(() => execute({ inputs: { source: packed(), target: packed() } }), /packed copies \(input "target"\)/);
});

test("a node without a geometry input is not checked", async () => {
  const [gated] = gateKinds([fake("test.Plain", { value: { kind: "data", type: "any" } })]);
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
