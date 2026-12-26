import assert from "node:assert/strict";
import test from "node:test";

import { createRuntime } from "../dist/index.js";
import { createNodeRuntimeHost } from "../dist/node.js";
import { coreNodeRegistration } from "../dist/builtins/core/index.js";

/**
 * The For Each box in the runtime: its contents cook once per piece, the
 * results come back in piece order, and nothing carries from one piece to the
 * next. These use probe nodes, so they test the loop and not the geometry.
 *
 * `cascade.geo.Piece` is registered here as a probe too: the runtime reads the
 * piece the box is cooking through that module id, and the real node is tested
 * with the geometry nodes.
 */

const registrations = new Map();

function core(id) {
  const found = coreNodeRegistration(id);
  if (!found) throw new Error(`${id} is not registered`);
  return found;
}

function project(moduleId, definition, execute) {
  registrations.set(moduleId, { kind: "definition-v1", moduleId, definition, loadExecute: async () => execute });
}

const ANY = { kind: "data", type: "any", default: null };

/** The box itself: `items` in, `each` runs the contents per item, the list comes out as `result`. */
project(
  "project.Box",
  {
    apiVersion: 1,
    runsOn: "portable",
    container: "foreach",
    inputs: { items: ANY },
    outputs: { result: { kind: "data", type: "any" } },
  },
  async ({ inputs, outputs, each }) => {
    outputs.result.set(await each(inputs.items ?? []));
  },
);

/** Stands in for the piece node: the box's piece, its index and its count, or piece 0 of 1 outside a box. */
project(
  "cascade.geo.Piece",
  {
    apiVersion: 1,
    runsOn: "portable",
    inputs: { geometry: ANY },
    outputs: {
      geometry: { kind: "data", type: "any" },
      index: { kind: "data", type: "any" },
      count: { kind: "data", type: "any" },
    },
  },
  ({ inputs, outputs }) => {
    outputs.geometry.set(inputs.geometry ?? null);
    outputs.index.set(0);
    outputs.count.set(1);
  },
);

project(
  "project.Value",
  { apiVersion: 1, runsOn: "portable", inputs: { value: ANY }, outputs: { value: { kind: "data", type: "any" } } },
  ({ inputs, outputs }) => outputs.value.set(inputs.value ?? null),
);

project(
  "project.Double",
  { apiVersion: 1, runsOn: "portable", inputs: { value: ANY }, outputs: { value: { kind: "data", type: "any" } } },
  ({ inputs, outputs }) => outputs.value.set(inputs.value * 2),
);

project(
  "project.Inc",
  { apiVersion: 1, runsOn: "portable", inputs: { value: ANY }, outputs: { value: { kind: "data", type: "any" } } },
  ({ inputs, outputs }) => outputs.value.set(inputs.value + 1),
);

project(
  "project.Scale",
  {
    apiVersion: 1,
    runsOn: "portable",
    inputs: { value: ANY, factor: ANY },
    outputs: { value: { kind: "data", type: "any" } },
  },
  ({ inputs, outputs }) => outputs.value.set(inputs.value * inputs.factor),
);

/** Packs what a piece knows about itself, so a test can see all three at once. */
project(
  "project.Pack",
  {
    apiVersion: 1,
    runsOn: "portable",
    inputs: { value: ANY, index: ANY, count: ANY },
    outputs: { value: { kind: "data", type: "any" } },
  },
  ({ inputs, outputs }) => outputs.value.set({ item: inputs.value, index: inputs.index, count: inputs.count }),
);

/** Sets its output only for odd inputs. Without the clear before each piece, an even piece would keep the odd one's value. */
project(
  "project.OddOnly",
  { apiVersion: 1, runsOn: "portable", inputs: { value: ANY }, outputs: { value: { kind: "data", type: "any" } } },
  ({ inputs, outputs }) => {
    if (inputs.value % 2 === 1) outputs.value.set(inputs.value * 10);
  },
);

project(
  "project.NullIf",
  { apiVersion: 1, runsOn: "portable", inputs: { value: ANY }, outputs: { value: { kind: "data", type: "any" } } },
  ({ inputs, outputs }) => outputs.value.set(inputs.value === 2 ? null : inputs.value),
);

let busyCalls = 0;
/** Takes about a millisecond per call, so a long loop is long enough for a timer to fire inside it. */
project(
  "project.Busy",
  { apiVersion: 1, runsOn: "portable", inputs: { value: ANY }, outputs: { value: { kind: "data", type: "any" } } },
  ({ inputs, outputs }) => {
    busyCalls += 1;
    const until = Date.now() + 1;
    while (Date.now() < until);
    outputs.value.set(inputs.value);
  },
);

project(
  "project.ThrowOn",
  { apiVersion: 1, runsOn: "portable", inputs: { value: ANY }, outputs: { value: { kind: "data", type: "any" } } },
  ({ inputs, outputs }) => {
    if (inputs.value === 2) throw new Error("test piece failure");
    outputs.value.set(inputs.value);
  },
);

/** Records whether its context carried `each`, so the test can see which containers were given it. */
const eachSeen = [];
project(
  "project.Plain",
  {
    apiVersion: 1,
    runsOn: "portable",
    container: "subnet",
    outputs: { value: { kind: "data", type: "any" } },
  },
  ({ each, outputs }) => {
    eachSeen.push(typeof each);
    outputs.value.set(0);
  },
);

/** A trigger source and sink, for the trigger refusal. */
project(
  "project.Source",
  {
    apiVersion: 1,
    runsOn: "portable",
    inputs: { start: { kind: "trigger" } },
    outputs: { next: { kind: "trigger" } },
  },
  ({ inputs, outputs }) => outputs.next.trigger(inputs.start?.payload),
);
project(
  "project.Sink",
  { apiVersion: 1, runsOn: "portable", inputs: { tick: { kind: "trigger" } } },
  () => {},
);

function host() {
  return createNodeRuntimeHost({
    modules: {
      resolve: async (id) => registrations.get(id) ?? core(id),
    },
  });
}

function document(nodes, connections = []) {
  return { version: "0.2", nodes, connections };
}

const OUTPUT = (parent) => ({ id: "out", module: "cascade.core.Output", parent, props: { outputIndex: 0 } });

/** A box of `items` whose contents are Piece -> body -> Output. */
function doubleBox(items) {
  return document(
    [
      { id: "box", module: "project.Box", inputs: { items } },
      { id: "piece", module: "cascade.geo.Piece", parent: "box" },
      { id: "double", module: "project.Double", parent: "box" },
      OUTPUT("box"),
    ],
    [
      [["piece", 0, "geometry"], ["double", 0, "value"]],
      [["double", 0, "value"], ["out", 0, "input"]],
    ],
  );
}

async function runGraph(doc, options) {
  const runtime = createRuntime({ host: host() });
  const graph = await runtime.load(doc);
  const run = await graph.run(options);
  return { graph, run };
}

test("each piece's result comes back by index, in piece order", async () => {
  const { graph, run } = await runGraph(doubleBox([1, 2, 3]));
  assert.deepEqual(run.diagnostics, []);
  assert.equal(run.status, "completed");
  assert.deepEqual(graph.getOutput("box", "result"), [2, 4, 6]);
});

test("a piece's item, index and count are readable inside the box", async () => {
  const doc = document(
    [
      { id: "box", module: "project.Box", inputs: { items: ["a", "b"] } },
      { id: "piece", module: "cascade.geo.Piece", parent: "box" },
      { id: "pack", module: "project.Pack", parent: "box" },
      OUTPUT("box"),
    ],
    [
      [["piece", 0, "geometry"], ["pack", 0, "value"]],
      [["piece", 0, "index"], ["pack", 0, "index"]],
      [["piece", 0, "count"], ["pack", 0, "count"]],
      [["pack", 0, "value"], ["out", 0, "input"]],
    ],
  );
  const { graph, run } = await runGraph(doc);
  assert.deepEqual(run.diagnostics, []);
  assert.deepEqual(graph.getOutput("box", "result"), [
    { item: "a", index: 0, count: 2 },
    { item: "b", index: 1, count: 2 },
  ]);
});

test("zero pieces give an empty result, and need no Output", async () => {
  const doc = document([{ id: "box", module: "project.Box", inputs: { items: [] } }]);
  const { graph, run } = await runGraph(doc);
  assert.deepEqual(run.diagnostics, []);
  assert.equal(run.status, "completed");
  assert.deepEqual(graph.getOutput("box", "result"), []);
});

test("a box with pieces and no Output fails, naming the box", async () => {
  const doc = document(
    [
      { id: "box", module: "project.Box", inputs: { items: [1] } },
      { id: "piece", module: "cascade.geo.Piece", parent: "box" },
    ],
  );
  const { run } = await runGraph(doc);
  assert.equal(run.status, "failed");
  assert.match(run.diagnostics[0].message, /box has no cascade\.core\.Output/);
});

test("an Output with nothing wired into it fails before any piece runs", async () => {
  // Unwired, the Output would hand on its input's default (null), which is the
  // same as a dropped piece. So it is refused up front, not read as nulls.
  const doc = document(
    [
      { id: "box", module: "project.Box", inputs: { items: [1, 2] } },
      { id: "piece", module: "cascade.geo.Piece", parent: "box" },
      { id: "double", module: "project.Double", parent: "box" },
      OUTPUT("box"),
    ],
    [[["piece", 0, "geometry"], ["double", 0, "value"]]],
  );
  const { run } = await runGraph(doc);
  assert.equal(run.status, "failed");
  assert.match(run.diagnostics[0].message, /out has nothing wired into it/);
});

test("a piece whose result is null is passed up as null, not as an error", async () => {
  const doc = document(
    [
      { id: "box", module: "project.Box", inputs: { items: [1, 2, 3] } },
      { id: "piece", module: "cascade.geo.Piece", parent: "box" },
      { id: "nullif", module: "project.NullIf", parent: "box" },
      OUTPUT("box"),
    ],
    [
      [["piece", 0, "geometry"], ["nullif", 0, "value"]],
      [["nullif", 0, "value"], ["out", 0, "input"]],
    ],
  );
  const { graph, run } = await runGraph(doc);
  assert.deepEqual(run.diagnostics, []);
  assert.deepEqual(graph.getOutput("box", "result"), [1, null, 3]);
});

test("a value one piece sets does not show up in a later piece that does not set it (trap 1)", async () => {
  // Piece 0 (value 1) sets the output; piece 1 (value 2) does not. Without the
  // clear, piece 1 would quietly return 10 — the last piece's value — and the
  // run would complete. With it, piece 1 has no result and the run says so.
  const doc = document(
    [
      { id: "box", module: "project.Box", inputs: { items: [1, 2, 3] } },
      { id: "piece", module: "cascade.geo.Piece", parent: "box" },
      { id: "odd", module: "project.OddOnly", parent: "box" },
      OUTPUT("box"),
    ],
    [
      [["piece", 0, "geometry"], ["odd", 0, "value"]],
      [["odd", 0, "value"], ["out", 0, "input"]],
    ],
  );
  const { run } = await runGraph(doc);
  assert.equal(run.status, "failed");
  // The Output itself is the one that finds nothing: its named piece is the one that was left empty.
  assert.match(run.diagnostics[0].message, /out failed on piece 1: /);
});

test("a wire from outside the box into its contents is read every piece", async () => {
  const doc = document(
    [
      { id: "factor", module: "project.Value", inputs: { value: 3 } },
      { id: "box", module: "project.Box", inputs: { items: [1, 2, 3] } },
      { id: "piece", module: "cascade.geo.Piece", parent: "box" },
      { id: "scale", module: "project.Scale", parent: "box" },
      OUTPUT("box"),
    ],
    [
      [["piece", 0, "geometry"], ["scale", 0, "value"]],
      [["factor", 0, "value"], ["scale", 0, "factor"]],
      [["scale", 0, "value"], ["out", 0, "input"]],
    ],
  );
  const { graph, run } = await runGraph(doc);
  assert.deepEqual(run.diagnostics, []);
  assert.deepEqual(graph.getOutput("box", "result"), [3, 6, 9]);
});

test("a wire leaving the box, other than its own result, is refused at load (trap 2)", async () => {
  const doc = doubleBox([1, 2]);
  doc.nodes.push({ id: "after", module: "project.Double" });
  doc.connections.push([["double", 0, "value"], ["after", 0, "value"]]);
  await assert.rejects(createRuntime({ host: host() }).load(doc), (error) => error.code === "runtime/foreach-wire-out");
});

test("a trigger into the box is refused at load (trap 3)", async () => {
  const doc = document(
    [
      { id: "source", module: "project.Source" },
      { id: "box", module: "project.Box", inputs: { items: [1] } },
      { id: "piece", module: "cascade.geo.Piece", parent: "box" },
      { id: "sink", module: "project.Sink", parent: "box" },
      OUTPUT("box"),
    ],
    [
      [["source", 0, "next"], ["sink", 0, "tick"]],
    ],
  );
  await assert.rejects(createRuntime({ host: host() }).load(doc), (error) => error.code === "runtime/foreach-trigger");
});

test("a cancel lands during a long loop, between pieces (trap 4)", async () => {
  // A thousand pieces at about a millisecond each. A timer cancels at 30 ms;
  // if the loop never yielded, the timer would wait for the whole run.
  busyCalls = 0;
  const doc = document(
    [
      { id: "box", module: "project.Box", inputs: { items: Array.from({ length: 1000 }, (_, i) => i) } },
      { id: "piece", module: "cascade.geo.Piece", parent: "box" },
      { id: "busy", module: "project.Busy", parent: "box" },
      OUTPUT("box"),
    ],
    [
      [["piece", 0, "geometry"], ["busy", 0, "value"]],
      [["busy", 0, "value"], ["out", 0, "input"]],
    ],
  );
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort("test cancellation"), 30);
  try {
    const { run } = await runGraph(doc, { signal: controller.signal });
    assert.equal(run.status, "cancelled");
    assert.ok(busyCalls < 1000, `expected the cancel to stop the loop early, ran ${busyCalls} pieces`);
  } finally {
    clearTimeout(timer);
  }
});

test("a failing node is named with its piece index (trap 8)", async () => {
  const doc = document(
    [
      { id: "box", module: "project.Box", inputs: { items: [1, 2, 3] } },
      { id: "piece", module: "cascade.geo.Piece", parent: "box" },
      { id: "boom", module: "project.ThrowOn", parent: "box" },
      OUTPUT("box"),
    ],
    [
      [["piece", 0, "geometry"], ["boom", 0, "value"]],
      [["boom", 0, "value"], ["out", 0, "input"]],
    ],
  );
  const { run } = await runGraph(doc);
  assert.equal(run.status, "failed");
  assert.match(run.diagnostics[0].message, /boom failed on piece 1: test piece failure/);
  assert.equal(run.diagnostics[0].path, "boom");
});

test("an error from a box inside a box names the inner node once (trap 8)", async () => {
  // The inner node fails on its own piece 1; the outer box must not wrap that
  // a second time with its own node name and piece.
  const doc = document(
    [
      { id: "outer", module: "project.Box", inputs: { items: [[1, 2], [1, 2, 3]] } },
      { id: "outerPiece", module: "cascade.geo.Piece", parent: "outer" },
      { id: "inner", module: "project.Box", parent: "outer", inputs: {} },
      { id: "innerPiece", module: "cascade.geo.Piece", parent: "inner" },
      { id: "boom", module: "project.ThrowOn", parent: "inner" },
      { id: "innerOut", module: "cascade.core.Output", parent: "inner", props: { outputIndex: 0 } },
      OUTPUT("outer"),
    ],
    [
      [["outerPiece", 0, "geometry"], ["inner", 0, "items"]],
      [["innerPiece", 0, "geometry"], ["boom", 0, "value"]],
      [["boom", 0, "value"], ["innerOut", 0, "input"]],
      [["inner", 0, "result"], ["out", 0, "input"]],
    ],
  );
  const { run } = await runGraph(doc);
  assert.equal(run.status, "failed");
  const message = run.diagnostics[0].message;
  assert.match(message, /boom failed on piece 1: test piece failure/);
  assert.equal(message.match(/boom/g).length, 1, message);
  assert.doesNotMatch(message, /outer|outerPiece/);
  assert.equal(run.diagnostics[0].path, "boom");
});

test("nested boxes: a box inside a box gives each outer piece its own inner result", async () => {
  // Outer items are two lists; each inner box doubles every number in its list.
  const doc = document(
    [
      { id: "outer", module: "project.Box", inputs: { items: [[1, 2], [3, 4, 5]] } },
      { id: "outerPiece", module: "cascade.geo.Piece", parent: "outer" },
      { id: "inner", module: "project.Box", parent: "outer" },
      { id: "innerPiece", module: "cascade.geo.Piece", parent: "inner" },
      { id: "double", module: "project.Double", parent: "inner" },
      { id: "innerOut", module: "cascade.core.Output", parent: "inner", props: { outputIndex: 0 } },
      OUTPUT("outer"),
    ],
    [
      [["outerPiece", 0, "geometry"], ["inner", 0, "items"]],
      [["innerPiece", 0, "geometry"], ["double", 0, "value"]],
      [["double", 0, "value"], ["innerOut", 0, "input"]],
      [["inner", 0, "result"], ["out", 0, "input"]],
    ],
  );
  const { graph, run } = await runGraph(doc);
  assert.deepEqual(run.diagnostics, []);
  assert.deepEqual(graph.getOutput("outer", "result"), [[2, 4], [6, 8, 10]]);
});

test("nested boxes: a box inside a Feedback runs its pieces on every step", async () => {
  // Each step doubles every number, two steps: [1,2,3] -> [2,4,6] -> [4,8,12].
  const doc = document(
    [
      { id: "fb", module: "cascade.core.Feedback", inputs: { initial: [1, 2, 3], steps: 2 } },
      { id: "prev", module: "cascade.core.Previous", parent: "fb" },
      { id: "box", module: "project.Box", parent: "fb" },
      { id: "piece", module: "cascade.geo.Piece", parent: "box" },
      { id: "double", module: "project.Double", parent: "box" },
      OUTPUT("box"),
      { id: "fbOut", module: "cascade.core.Output", parent: "fb", props: { outputIndex: 0 } },
    ],
    [
      [["prev", 0, "value"], ["box", 0, "items"]],
      [["piece", 0, "geometry"], ["double", 0, "value"]],
      [["double", 0, "value"], ["out", 0, "input"]],
      [["box", 0, "result"], ["fbOut", 0, "input"]],
    ],
  );
  const { graph, run } = await runGraph(doc);
  assert.deepEqual(run.diagnostics, []);
  assert.deepEqual(graph.getOutput("fb", "result"), [4, 8, 12]);
});

test("nested boxes: a Feedback inside a box runs its steps for each piece", async () => {
  // Each piece starts from its own item and adds one, three steps.
  const doc = document(
    [
      { id: "box", module: "project.Box", inputs: { items: [10, 20] } },
      { id: "piece", module: "cascade.geo.Piece", parent: "box" },
      { id: "fb", module: "cascade.core.Feedback", parent: "box", inputs: { steps: 3 } },
      { id: "prev", module: "cascade.core.Previous", parent: "fb" },
      { id: "inc", module: "project.Inc", parent: "fb" },
      { id: "fbOut", module: "cascade.core.Output", parent: "fb", props: { outputIndex: 0 } },
      OUTPUT("box"),
    ],
    [
      [["piece", 0, "geometry"], ["fb", 0, "initial"]],
      [["prev", 0, "value"], ["inc", 0, "value"]],
      [["inc", 0, "value"], ["fbOut", 0, "input"]],
      [["fb", 0, "result"], ["out", 0, "input"]],
    ],
  );
  const { graph, run } = await runGraph(doc);
  assert.deepEqual(run.diagnostics, []);
  assert.deepEqual(graph.getOutput("box", "result"), [13, 23]);
});

test("each is given only to a For Each box, not to other containers", async () => {
  eachSeen.length = 0;
  const doc = document([
    { id: "plain", module: "project.Plain" },
    { id: "box", module: "project.Box", inputs: { items: [] } },
  ]);
  const { run } = await runGraph(doc);
  assert.deepEqual(run.diagnostics, []);
  assert.deepEqual(eachSeen, ["undefined"]);
});
