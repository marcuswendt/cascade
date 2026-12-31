import assert from "node:assert/strict";
import test from "node:test";

import {
  PieceMemory, boxGeometry, createRuntime, createStringAttribute, mergeGeometries, setAttribute, setGroup,
} from "../dist/index.js";
import { createNodeRuntimeHost } from "../dist/node.js";
import { coreNodeRegistration } from "../dist/builtins/core/index.js";
import { geoNodeRegistration } from "../dist/builtins/geo/index.js";
import { sameValue } from "../dist/pieceMemory.js";

/** A loop over pieces does not run an unchanged piece again, and gives the same result as if it had. */

const WIRED = { kind: "data", type: "any", default: null };
const GEOMETRY = { kind: "data", type: "geometry" };
const ANY = { kind: "data", type: "any" };

/** `moves[i]` lifts box i. New arrays every call, as an upstream cook makes. */
const boxes = (moves, named = true) => {
  const joined = mergeGeometries(moves.map((z, index) => boxGeometry({ size: [1, 1, 1], center: [index * 3, 0, z] })));
  if (!named) return joined;
  const names = Array.from({ length: joined.pointCount }, (_, point) => `box${Math.floor(point / 8)}`);
  return setGroup(setAttribute(joined, "point", "name", createStringAttribute(names)), "primitive", "first", [0, 1, 2]);
};

/** A small world per test: its geometry, its counted body, and its runtimes. */
function setup({ definition = {}, module = "cascade.test.Work", pieces, solids } = {}) {
  const world = { given: boxes([0, 0, 0, 0]), value: 1, runs: [] };
  const registrations = new Map();
  world.register = (registration) => registrations.set(registration.moduleId, registration);
  const add = (moduleId, shape, execute) => registrations.set(moduleId, {
    kind: "definition-v1", moduleId, definition: { apiVersion: 1, runsOn: "portable", ...shape }, loadExecute: async () => execute,
  });
  add("project.Given", { outputs: { geometry: GEOMETRY } }, ({ outputs }) => outputs.geometry.set(world.given));
  add("project.Value", { outputs: { value: ANY } }, ({ outputs }) => outputs.value.set(world.value));
  add(module, {
    inputs: { geometry: WIRED, extra: WIRED },
    outputs: { geometry: ANY },
    props: { size: { type: "float", default: 1 } },
    ...definition,
  }, async ({ inputs, outputs, props }) => {
    world.runs.push(Math.round((inputs.geometry.point.P.data[0] + 0.5) / 3));
    await world.during?.(world.runs.length);
    outputs.geometry.set(world.work ? world.work(inputs, props) : inputs.geometry);
  });
  add("cascade.test.Maybe", { inputs: { geometry: WIRED }, outputs: { found: ANY } }, ({ inputs, outputs }) => {
    if (inputs.geometry.point.P.data[0] < 1) outputs.found.set("first");
  });
  const host = {
    ...createNodeRuntimeHost({
      modules: { resolve: async (id) => registrations.get(id) ?? geoNodeRegistration(id) ?? coreNodeRegistration(id) },
    }),
    nodeCapabilities: () => ({ assets: { solids } }),
  };
  world.load = ([nodes, connections]) =>
    createRuntime({ host, ...(pieces ? { pieces } : {}) }).load({ version: "0.2", nodes, connections });
  /** Cooks, and says which pieces' bodies ran. */
  world.cook = async (graph, options, status = "completed") => {
    world.runs = [];
    const run = await graph.run(options);
    assert.equal(run.status, status, JSON.stringify(run.diagnostics));
    return { ran: world.runs, result: graph.getOutput("each", "geometry") };
  };
  return world;
}

const wire = (from, output, to, input) => [[from, 0, output], [to, 0, input]];
const output = (id, parent) => ({ id, module: "cascade.core.Output", parent, props: { outputIndex: 0 } });
/** A For Each box around one node, `work`, whose piece goes into `input`. */
const box = (work = { module: "cascade.test.Work" }, { input = "geometry", nodes = [], wires = [] } = {}) => [
  [
    { id: "given", module: "project.Given" },
    { id: "value", module: "project.Value" },
    { id: "each", module: "cascade.geo.ForEach" },
    { id: "piece", module: "cascade.geo.Piece", parent: "each" },
    { id: "work", ...work, parent: "each" },
    output("out", "each"),
    ...nodes,
  ],
  [
    wire("given", "geometry", "each", "geometry"),
    wire("piece", "geometry", "work", input),
    wire("work", "geometry", "out", "input"),
    ...wires,
  ],
];
const ALL = [0, 1, 2, 3];

test("only the last piece runs when nothing changed, and one more when one piece did", async () => {
  const world = setup();
  const graph = await world.load(box());
  assert.deepEqual((await world.cook(graph)).ran, ALL);
  world.given = boxes([0, 0, 0, 0]);
  assert.deepEqual((await world.cook(graph)).ran, [3]);
  world.given = boxes([0, 5, 0, 0]);
  const changed = await world.cook(graph);
  assert.deepEqual(changed.ran, [1, 3]);
  assert.deepEqual(changed.result, (await world.cook(await world.load(box()))).result);
});

test("a remembered piece says again what its body said of it", async () => {
  const world = setup();
  // Only the first piece speaks, and only the last cooks in the second run.
  const registration = { kind: "definition-v1", moduleId: "cascade.test.Warns",
    definition: { apiVersion: 1, runsOn: "portable", inputs: { geometry: WIRED }, outputs: { geometry: ANY } },
    loadExecute: async () => warns };
  const warns = ({ inputs, outputs, warn }) => {
    if (inputs.geometry.point.P.data[0] < 1) warn("first");
    outputs.geometry.set(inputs.geometry);
  };
  world.register(registration);
  const graph = await world.load(box({ module: "cascade.test.Warns" }));
  let said = [];
  graph.subscribe((event) => { if (event.type === "diagnostic") said.push([event.diagnostic.path, event.diagnostic.message]); });
  for (let round = 0; round < 2; round += 1) {
    said = [];
    world.given = boxes([0, 0, 0, 0]);
    await world.cook(graph);
    assert.deepEqual(said, [["work", "first"]], `run ${round}`);
  }
});

test("a changed body prop or outside value runs every piece", async () => {
  const world = setup();
  const graph = await world.load(box(undefined, { wires: [wire("value", "value", "work", "extra")] }));
  await world.cook(graph);
  await graph.setProp("work", "size", 2);
  assert.deepEqual((await world.cook(graph)).ran, ALL);
  for (const [value, expected] of [[2, ALL], [{ list: [0] }, ALL], [{ list: [0] }, [3]], [{ list: [-0] }, ALL]]) {
    world.value = value;
    assert.deepEqual((await world.cook(graph)).ran, expected);
  }
});

test("pieces are kept by index: one added at the end runs alone, one at the front moves them all", async () => {
  const world = setup();
  const graph = await world.load(box());
  world.given = boxes([0, 0, 0, 0], false);
  await world.cook(graph);
  world.given = boxes([0, 0, 0, 0, 0], false);
  assert.deepEqual((await world.cook(graph)).ran, [4]);
  world.given = boxes([7, 0, 1, 2, 3, 4], false);
  assert.deepEqual((await world.cook(graph)).ran, [0, 2, 3, 4, 5]);
  world.given = boxes([0, 0], false);
  await world.cook(graph);
  world.given = boxes([0, 0, 0, 0], false);
  assert.deepEqual((await world.cook(graph)).ran, [2, 3], "pieces past the end were forgotten");
});

test("the count matters only to a body that reads it", async () => {
  const world = setup();
  const graph = await world.load(box(undefined, { wires: [wire("piece", "count", "work", "extra")] }));
  await world.cook(graph);
  assert.deepEqual((await world.cook(graph)).ran, [3]);
  world.given = boxes([0, 0, 0, 0, 0]);
  assert.deepEqual((await world.cook(graph)).ran, [...ALL, 4]);
});

test("reused results are the same as cooked ones: attributes, groups, kinds and volumes", async () => {
  for (const work of [
    { module: "cascade.geo.Transform", inputs: { translate: [0, 2, 0] } },
    { module: "cascade.geo.MeshToVolume", inputs: { divisions: 6 } },
  ]) {
    const world = setup();
    const graph = await world.load(box(work));
    await world.cook(graph);
    world.given = boxes([0, 1, 0, 0]);
    assert.deepEqual((await world.cook(graph)).result, (await world.cook(await world.load(box(work)))).result, work.module);
  }
});

test("packed copies of one outside shape stay one shape when that shape is made again", async () => {
  const world = setup();
  const graph = box({ module: "cascade.geo.CopyToPoints", props: { pack: true } }, { input: "target", wires: [wire("value", "value", "work", "source")] });
  const loaded = await world.load(graph);
  for (const moves of [[0, 0, 0, 0], [0, 1, 0, 0]]) {
    world.value = boxGeometry({ size: [1, 1, 1] });
    world.given = boxes(moves);
    const { result } = await world.cook(loaded);
    assert.equal(result.packed.shapes.length, 1);
    assert.deepEqual(result, (await world.cook(await world.load(graph))).result);
  }
});

test("a body is never reused with a node in it that is not a pure library node", async () => {
  for (const options of [
    { module: "project.Work" },
    { module: "commons.Work" },
    { definition: { capabilities: ["assets"] } },
    { definition: { source: "live" } },
    { definition: { ioBound: true } },
    { definition: { runsOn: "server" } },
  ]) {
    const world = setup(options);
    const graph = await world.load(box({ module: options.module ?? "cascade.test.Work" }));
    await world.cook(graph);
    assert.deepEqual((await world.cook(graph)).ran, ALL, JSON.stringify(options));
  }
});

test("Boolean is reused: its capability only reaches the solid kernel", async () => {
  let combined = 0;
  const world = setup({ solids: {
    combine: async (_operation, a) => { combined += 1; return a[0]; },
    triangulate: async (polygons) => polygons.map((polygon) => polygon.slice(2).map((_, index) => [0, index + 1, index + 2])),
  } });
  const graph = await world.load(box({ module: "cascade.geo.Boolean" }, {
    input: "a", nodes: [{ id: "cutter", module: "cascade.geo.Box" }], wires: [wire("cutter", "geometry", "work", "b")],
  }));
  await world.cook(graph);
  assert.equal(combined, 4);
  await world.cook(graph);
  assert.equal(combined, 5);
});

test("a block reuses as the box does, unless its body reads the whole geometry", async () => {
  for (const [whole, expected] of [[false, [1, 3]], [true, ALL]]) {
    const world = setup();
    const graph = await world.load([
      [
        { id: "given", module: "project.Given" },
        { id: "loop", module: "cascade.geo.Loop" },
        { id: "piece", module: "cascade.geo.LoopPiece" },
        { id: "work", module: "cascade.test.Work" },
        { id: "each", module: "cascade.geo.LoopEnd" },
      ],
      [
        wire("given", "geometry", "loop", "geometry"),
        wire("loop", "loop", "piece", "loop"),
        wire("loop", "loop", "each", "loop"),
        wire("piece", "geometry", "work", "geometry"),
        wire("work", "geometry", "each", "geometry"),
        ...(whole ? [wire("loop", "loop", "work", "extra")] : []),
      ],
    ]);
    await world.cook(graph);
    world.given = boxes([0, 5, 0, 0]);
    assert.deepEqual((await world.cook(graph)).ran, expected);
  }
});

test("an unchanged outer piece skips the loop inside it", async () => {
  const world = setup();
  const graph = await world.load([
    [
      { id: "given", module: "project.Given" },
      { id: "each", module: "cascade.geo.ForEach" },
      { id: "outerPiece", module: "cascade.geo.Piece", parent: "each" },
      { id: "inner", module: "cascade.geo.ForEach", parent: "each", props: { pieces: "primitive" } },
      { id: "innerPiece", module: "cascade.geo.Piece", parent: "inner" },
      { id: "work", module: "cascade.test.Work", parent: "inner" },
      output("innerOut", "inner"),
      output("out", "each"),
    ],
    [
      wire("given", "geometry", "each", "geometry"),
      wire("outerPiece", "geometry", "inner", "geometry"),
      wire("innerPiece", "geometry", "work", "geometry"),
      wire("work", "geometry", "innerOut", "input"),
      wire("inner", "geometry", "out", "input"),
    ],
  ]);
  assert.equal((await world.cook(graph)).ran.length, 24);
  assert.equal((await world.cook(graph)).ran.length, 6);
  await graph.setProp("work", "size", 3);
  assert.equal((await world.cook(graph)).ran.length, 24);
});

test("a node in a nested loop that sets nothing does not show an earlier piece's value", async () => {
  const world = setup();
  const seen = [];
  world.work = (inputs) => { seen.push(inputs.extra ?? null); return inputs.geometry; };
  const graph = await world.load([
    [
      { id: "given", module: "project.Given" },
      { id: "each", module: "cascade.geo.ForEach" },
      { id: "piece", module: "cascade.geo.Piece", parent: "each" },
      { id: "steps", module: "cascade.core.Feedback", parent: "each", inputs: { steps: 1 } },
      { id: "maybe", module: "cascade.test.Maybe", parent: "steps" },
      { id: "work", module: "cascade.test.Work", parent: "steps" },
      output("stepOut", "steps"),
      output("out", "each"),
    ],
    [
      wire("given", "geometry", "each", "geometry"),
      wire("piece", "geometry", "maybe", "geometry"),
      wire("piece", "geometry", "work", "geometry"),
      wire("maybe", "found", "work", "extra"),
      wire("work", "geometry", "stepOut", "input"),
      wire("steps", "result", "out", "input"),
    ],
  ]);
  await world.cook(graph);
  assert.deepEqual(seen, ["first", null, null, null]);
});

test("a clock moved while the loop runs reaches the pieces after it, and nothing from then on is kept", async () => {
  const world = setup();
  const graph = await world.load(box({ module: "cascade.test.Work", props: { size: { value: 1, expression: "$F" } } }));
  await world.cook(graph, { frame: 1 });
  const sizes = [];
  world.work = (inputs, props) => { sizes.push(props.size); return inputs.geometry; };
  world.given = boxes([5, 0, 0, 0]);
  world.during = (run) => (run === 1 ? graph.setFrame(2) : undefined);
  assert.deepEqual((await world.cook(graph)).ran, ALL);
  assert.deepEqual(sizes, [1, 2, 2, 2]);
  world.during = undefined;
  assert.deepEqual((await world.cook(graph, { frame: 1 })).ran, [0, 3], "piece 0 was cooking when the clock moved");
});

test("a cancelled run does not keep the piece it stopped in, and a failed piece runs again", async () => {
  const world = setup();
  const graph = await world.load(box());
  const stop = new AbortController();
  world.during = (run) => { if (run === 3) stop.abort(); };
  await world.cook(graph, { signal: stop.signal }, "cancelled");
  world.during = undefined;
  assert.deepEqual((await world.cook(graph)).ran, [2, 3]);
  world.given = boxes([0, 5, 0, 0]);
  world.work = () => { throw new Error("no"); };
  await world.cook(graph, {}, "failed");
  world.work = undefined;
  assert.deepEqual((await world.cook(graph)).ran, [1, 3]);
});

test("a host that watches passes has every piece cooked, or says which one it shows", async () => {
  const world = setup();
  const graph = await world.load(box());
  await world.cook(graph);
  const passes = [];
  const onLoopPass = (pass) => passes.push(pass.index);
  assert.deepEqual((await world.cook(graph, { onLoopPass })).ran, ALL);
  passes.length = 0;
  const showsPiece = (id, index) => id === "each" && index === 1;
  assert.deepEqual((await world.cook(graph, { onLoopPass, showsPiece })).ran, [1, 3]);
  assert.deepEqual(passes, ALL);
});

test("a memory handed over outlives the runtime, and keeps to its limit", async () => {
  const pieces = new PieceMemory();
  const world = setup({ pieces });
  await world.cook(await world.load(box()));
  assert.deepEqual((await world.cook(await world.load(box()))).ran, [3]);
  const limit = pieces.bytes / 2;
  const small = new PieceMemory(limit);
  const tight = setup({ pieces: small });
  const graph = await tight.load(box());
  const { result } = await tight.cook(graph);
  assert.ok(small.bytes > 0 && small.bytes <= limit);
  const again = await tight.cook(graph);
  assert.ok(again.ran.length > 1 && again.ran.length < 4, String(again.ran));
  assert.deepEqual(again.result, result);
});

const signature = (settings) => ({ settings, loaders: [], outside: [] });

test("the least recently used loop is dropped first, and an old run cannot write into a new record", () => {
  const memory = new PieceMemory(100);
  const fill = (id) => memory.keep(memory.open(id, signature(1)), 0, "piece", new Uint8Array(40));
  fill("a");
  fill("b");
  memory.open("a", signature(1));
  fill("c");
  assert.equal(memory.open("b", signature(1)).pieces.size, 0);
  const old = memory.open("a", signature(1));
  assert.equal(old.pieces.size, 1);
  const next = memory.open("a", signature(2));
  memory.keep(old, 1, "piece", new Uint8Array(1));
  assert.equal(old.pieces.size, 1);
  assert.equal(next.pieces.size, 0);
});

test("a buffer several pieces share is counted once, and a replaced piece gives its bytes back", () => {
  const memory = new PieceMemory(100);
  const record = memory.open("a", signature(1));
  const shared = new Uint8Array(30);
  memory.keep(record, 0, shared, new Uint8Array(10));
  memory.keep(record, 1, shared, new Uint8Array(10));
  assert.equal(memory.bytes, 50);
  memory.keep(record, 0, shared, new Uint8Array(20));
  assert.equal(memory.bytes, 60);
  memory.trim(record, 0);
  assert.equal(memory.bytes, 0);
});

test("the same value is the same bit for bit", () => {
  const cycle = () => { const value = {}; value.self = value; return value; };
  for (const [a, b] of [
    [NaN, NaN], [{ a: [1, "x"] }, { a: [1, "x"] }], [Float64Array.of(1, NaN), Float64Array.of(1, NaN)],
    [new Uint8Array([9, 1, 2, 3]).subarray(1), new Uint8Array([1, 2, 3])],
  ]) assert.ok(sameValue(a, b));
  for (const [a, b] of [
    [0, -0], [Float32Array.of(0), Float32Array.of(-0)], [{ a: 1, b: 2 }, { b: 2, a: 1 }], [{ a: undefined }, {}], [1, "1"], [null, {}],
    [Int32Array.of(1), Uint32Array.of(1)], [[1], [1, 2]], [[1], { 0: 1 }], [new Date(0), new Date(0)], [new Map(), new Map()], [cycle(), cycle()],
  ]) assert.ok(!sameValue(a, b));
});
