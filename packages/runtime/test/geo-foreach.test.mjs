import assert from "node:assert/strict";
import test from "node:test";

import { GeometryBuilder, createRuntime, emptyGeometry, groupIndices, readAttribute } from "../dist/index.js";
import { createNodeRuntimeHost } from "../dist/node.js";
import { coreNodeRegistration } from "../dist/builtins/core/index.js";
import { geoNodeRegistration } from "../dist/builtins/geo/index.js";

/**
 * The For Each and Piece nodes, run in graphs with the real geometry nodes.
 * `foreach.test.mjs` tests the loop itself with probes, and `pieces.test.mjs`
 * the splitter; this is about the two put together.
 */

const probes = new Map();

function probe(moduleId, definition, execute) {
  probes.set(moduleId, {
    kind: "definition-v1",
    moduleId,
    definition: { apiVersion: 1, runsOn: "portable", ...definition },
    loadExecute: async () => execute,
  });
}

const GEOMETRY = { geometry: { kind: "data", type: "geometry" } };
const ANY = { kind: "data", type: "any", default: null };

/** The geometry `runBox` was given: a document only holds JSON. */
let given;
let sourceCooks = 0;
probe("project.Given", { outputs: GEOMETRY }, ({ outputs }) => {
  sourceCooks += 1;
  outputs.geometry.set(given);
});

/** Calls `body` with the piece and its index; what it returns is the output. */
let body;
let bodyCalls = 0;
probe(
  "project.Body",
  { inputs: { geometry: ANY, index: ANY }, outputs: { result: { kind: "data", type: "any" } } },
  ({ inputs, outputs }) => {
    bodyCalls += 1;
    outputs.result.set(body(inputs.geometry, inputs.index));
  },
);

function host() {
  return createNodeRuntimeHost({
    modules: { resolve: async (id) => probes.get(id) ?? geoNodeRegistration(id) ?? coreNodeRegistration(id) },
  });
}

async function runGraph(nodes, connections, options) {
  const graph = await createRuntime({ host: host() }).load({ version: "0.2", nodes, connections });
  return { graph, run: await graph.run(options) };
}

const wire = (from, output, to, input) => [[from, 0, output], [to, 0, input]];
const output = (id, parent) => ({ id, module: "cascade.core.Output", parent, props: { outputIndex: 0 } });

/** Given -> For Each { Piece -> Body -> Output }. */
async function runBox(geometry, { props = {}, map = (piece) => piece, options } = {}) {
  given = geometry;
  body = map;
  bodyCalls = 0;
  const { graph, run } = await runGraph(
    [
      { id: "given", module: "project.Given" },
      { id: "each", module: "cascade.geo.ForEach", props },
      { id: "piece", module: "cascade.geo.Piece", parent: "each" },
      { id: "body", module: "project.Body", parent: "each" },
      output("out", "each"),
    ],
    [
      wire("given", "geometry", "each", "geometry"),
      wire("piece", "geometry", "body", "geometry"),
      wire("piece", "index", "body", "index"),
      wire("body", "result", "out", "input"),
    ],
    options,
  );
  return { graph, run, result: graph.getOutput("each", "geometry") };
}

async function boxResult(geometry, options) {
  const { run, result } = await runBox(geometry, options);
  assert.deepEqual(run.diagnostics, []);
  return result;
}

const values = (geometry, level, name) =>
  Array.from({ length: geometry[`${level}Count`] }, (_, index) => readAttribute(geometry[level][name], index));
const names = (geometry) => values(geometry, "primitive", "name");
const xs = (geometry) => values(geometry, "point", "P").map(([x]) => x);

/** Triangles of the same shape, ten apart, with attributes, groups and detail; `loose` adds points no face uses. */
function triangles(faceNames, loose = 0) {
  const builder = new GeometryBuilder({ positionSize: 3 });
  faceNames.forEach((_, face) => {
    const first = face * 3;
    builder.addPoint(face * 10, 0, 0);
    builder.addPoint(face * 10 + 1, 0, 0);
    builder.addPoint(face * 10, 1, 0);
    builder.addPrimitive([first, first + 1, first + 2], { closed: true });
  });
  for (let point = 0; point < loose; point += 1) builder.addPoint(1000 + point, 0, 0);
  const pointCount = faceNames.length * 3 + loose;
  builder.setNumericAttribute("point", "id", Array.from({ length: pointCount }, (_, index) => index), 1, "i32");
  builder.setStringAttribute("primitive", "name", faceNames);
  builder.setDetail("source", "test");
  for (let face = 0; face < faceNames.length; face += 2) builder.addToPrimitiveGroup("even", face);
  builder.addToPointGroup("first", 0);
  return builder.build();
}

/** Two triangles that share one point, and a third that shares an edge with the second. */
function touching() {
  const builder = new GeometryBuilder({ positionSize: 3 });
  for (let point = 0; point < 6; point += 1) builder.addPoint(point, point % 2, 0);
  for (const face of [[0, 1, 2], [2, 3, 4], [3, 4, 5]]) builder.addPrimitive(face, { closed: true });
  return builder.build();
}

/** The size of each piece the box ran, in order. */
async function piecesOf(geometry, props) {
  const seen = [];
  await boxResult(geometry, {
    props,
    map: (piece, index) => {
      assert.equal(index, seen.length);
      seen.push([piece.pointCount, piece.primitiveCount]);
      return piece;
    },
  });
  return seen;
}

test("connected pieces are the default, by point or by edge, and a loose point is a piece", async () => {
  assert.deepEqual(await piecesOf(triangles(["a", "b"], 1)), [[3, 1], [3, 1], [1, 0]]);
  assert.deepEqual(await piecesOf(touching()), [[6, 3]]);
  assert.deepEqual(await piecesOf(touching(), { by: "edge" }), [[3, 1], [4, 2]]);
});

test("each primitive is a piece, and loose points are left out", async () => {
  assert.deepEqual(await piecesOf(touching(), { pieces: "primitive" }), [[3, 1], [3, 1], [3, 1]]);
  assert.equal((await boxResult(triangles(["a", "b"], 2), { props: { pieces: "primitive" } })).pointCount, 6);
});

test("an attribute's values are pieces, in order of first appearance", async () => {
  const result = await boxResult(triangles(["b", "a", "b"]), { props: { pieces: "attribute", attributeName: "name" } });
  assert.deepEqual(names(result), ["b", "b", "a"]);
  assert.deepEqual(xs(result), [0, 1, 0, 20, 21, 20, 10, 11, 10]);
});

test("an attribute neither level has fails and names it", async () => {
  const { run } = await runBox(triangles(["a"]), { props: { pieces: "attribute", attributeName: "nope" } });
  assert.equal(run.status, "failed");
  assert.match(run.diagnostics[0].message, /no primitive or point attribute is named "nope"/);
});

test("the merge keeps piece order, attributes, groups and detail", async () => {
  const result = await boxResult(triangles(["a", "b", "c"]));
  assert.deepEqual(names(result), ["a", "b", "c"]);
  assert.deepEqual(values(result, "point", "id"), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual([...groupIndices(result.primitiveGroups.even)], [0, 2]);
  assert.deepEqual([...groupIndices(result.pointGroups.first)], [0]);
  assert.deepEqual(result.detail, triangles(["a"]).detail);
});

test("the input is cooked once, and the body once per piece", async () => {
  sourceCooks = 0;
  await boxResult(triangles(["a", "b", "c", "d"]));
  assert.equal(sourceCooks, 1);
  assert.equal(bodyCalls, 4);
});

test("an empty or null result drops the piece", async () => {
  for (const nothing of [null, emptyGeometry(3)]) {
    const result = await boxResult(triangles(["a", "b", "c"]), { map: (piece, index) => (index === 1 ? nothing : piece) });
    assert.deepEqual(names(result), ["a", "c"]);
  }
});

/** Nothing in it, but every name `triangles` has. */
function assertEmptyLikeTriangles(result) {
  assert.deepEqual([result.pointCount, result.primitiveCount], [0, 0]);
  assert.deepEqual(Object.keys(result.point).sort(), ["P", "id"]);
  assert.deepEqual(Object.keys(result.primitive), ["name"]);
  assert.deepEqual(Object.keys(result.primitiveGroups), ["even"]);
  assert.deepEqual(result.detail, triangles(["a"]).detail);
}

test("no pieces gives empty geometry with the input's attributes, whether none came in or all were dropped", async () => {
  const dropped = await boxResult(triangles(["a", "b"]), { map: () => null });
  assertEmptyLikeTriangles(dropped);
  assertEmptyLikeTriangles(await boxResult(dropped));
  assert.equal(bodyCalls, 0);
});

test("a cancel during a long loop stops it and sets no output", async () => {
  const controller = new AbortController();
  const count = 1000;
  const { run, result } = await runBox(triangles(Array.from({ length: count }, (_, face) => `f${face}`)), {
    options: { signal: controller.signal },
    map: (piece, index) => {
      // A timer, not a direct abort: it only fires if the loop lets it in.
      if (index === 0) setTimeout(() => controller.abort("test cancellation"), 0);
      const until = Date.now() + 1;
      while (Date.now() < until);
      return piece;
    },
  });
  assert.equal(run.status, "cancelled");
  assert.ok(bodyCalls > 0 && bodyCalls < count, `ran ${bodyCalls} pieces`);
  assert.equal(result, undefined);
});

test("a node that fails inside is named with its piece", async () => {
  const { run } = await runBox(triangles(["a", "b", "c"]), {
    map: (piece, index) => {
      if (index === 2) throw new Error("test failure");
      return piece;
    },
  });
  assert.equal(run.status, "failed");
  assert.match(run.diagnostics[0].message, /body failed on piece 2: test failure/);
});

test("a result that is not geometry fails, naming the box and the piece", async () => {
  for (const [wrong, said] of [[7, /each piece 1 gave a value of type number, not geometry/], [[1], /each piece 1 gave an array, not geometry/]]) {
    const { run } = await runBox(triangles(["a", "b"]), { map: (piece, index) => (index === 1 ? wrong : piece) });
    assert.equal(run.status, "failed");
    assert.match(run.diagnostics[0].message, said);
  }
});

test("a host without context.each is told so", async () => {
  const execute = await geoNodeRegistration("cascade.geo.ForEach").loadExecute();
  await assert.rejects(
    async () => execute({ inputs: {}, props: { pieces: "connected", attributeName: "", by: "point" }, outputs: {}, signal: { aborted: false } }),
    /geometry\/foreach-unsupported/,
  );
});

test("Piece outside a box passes its input through as piece 0 of 1", async () => {
  given = triangles(["a", "b"]);
  const { graph, run } = await runGraph(
    [{ id: "given", module: "project.Given" }, { id: "piece", module: "cascade.geo.Piece" }],
    [wire("given", "geometry", "piece", "geometry")],
  );
  assert.deepEqual(run.diagnostics, []);
  assert.equal(graph.getOutput("piece", "geometry"), given);
  assert.deepEqual([graph.getOutput("piece", "index"), graph.getOutput("piece", "count")], [0, 1]);
});

test("contents read wires from outside the box on every piece", async () => {
  given = triangles(["a", "b"]);
  const { graph, run } = await runGraph(
    [
      { id: "given", module: "project.Given" },
      { id: "square", module: "cascade.geo.Rectangle" },
      { id: "each", module: "cascade.geo.ForEach" },
      { id: "piece", module: "cascade.geo.Piece", parent: "each" },
      { id: "copy", module: "cascade.geo.CopyToPoints", parent: "each" },
      output("out", "each"),
    ],
    [
      wire("given", "geometry", "each", "geometry"),
      wire("square", "geometry", "copy", "source"),
      wire("piece", "geometry", "copy", "target"),
      wire("copy", "geometry", "out", "input"),
    ],
  );
  assert.deepEqual(run.diagnostics, []);
  // Three points per piece, a four-point square on each.
  assert.equal(graph.getOutput("each", "geometry").primitiveCount, 6);
  assert.equal(graph.getOutput("each", "geometry").pointCount, 24);
});

test("Scatter repeats in every piece until Piece's index drives its seed", async () => {
  given = triangles(["a", "b"]);
  const scatter = async (...extra) => {
    const { graph, run } = await runGraph(
      [
        { id: "given", module: "project.Given" },
        { id: "each", module: "cascade.geo.ForEach" },
        { id: "piece", module: "cascade.geo.Piece", parent: "each" },
        { id: "scatter", module: "cascade.geo.Scatter", parent: "each", inputs: { count: 5 } },
        output("out", "each"),
      ],
      [
        wire("given", "geometry", "each", "geometry"),
        wire("piece", "geometry", "scatter", "geometry"),
        wire("scatter", "geometry", "out", "input"),
        ...extra,
      ],
    );
    assert.deepEqual(run.diagnostics, []);
    const all = xs(graph.getOutput("each", "geometry"));
    assert.equal(all.length, 10);
    // The second triangle is ten along from the first.
    return Math.max(...all.slice(0, 5).map((x, index) => Math.abs(all[index + 5] - 10 - x)));
  };
  assert.ok((await scatter()) < 1e-4);
  assert.ok((await scatter(wire("piece", "index", "scatter", "seed"))) > 1e-2);
});

test("For Each in For Each: each group's parts are its own pieces", async () => {
  given = triangles(["b", "a", "b"]);
  const seen = [];
  body = (piece, index) => {
    seen.push([names(piece)[0], index]);
    return piece;
  };
  const { graph, run } = await runGraph(
    [
      { id: "given", module: "project.Given" },
      { id: "outer", module: "cascade.geo.ForEach", props: { pieces: "attribute", attributeName: "name" } },
      { id: "outerPiece", module: "cascade.geo.Piece", parent: "outer" },
      { id: "inner", module: "cascade.geo.ForEach", parent: "outer" },
      { id: "innerPiece", module: "cascade.geo.Piece", parent: "inner" },
      { id: "body", module: "project.Body", parent: "inner" },
      output("innerOut", "inner"),
      output("outerOut", "outer"),
    ],
    [
      wire("given", "geometry", "outer", "geometry"),
      wire("outerPiece", "geometry", "inner", "geometry"),
      wire("innerPiece", "geometry", "body", "geometry"),
      wire("innerPiece", "index", "body", "index"),
      wire("body", "result", "innerOut", "input"),
      wire("inner", "geometry", "outerOut", "input"),
    ],
  );
  assert.deepEqual(run.diagnostics, []);
  assert.deepEqual(seen, [["b", 0], ["b", 1], ["a", 0]]);
  assert.deepEqual(names(graph.getOutput("outer", "geometry")), ["b", "b", "a"]);
});

test("For Each in Feedback: every step splits what the last one made", async () => {
  given = triangles(["a", "b"]);
  const { graph, run } = await runGraph(
    [
      { id: "given", module: "project.Given" },
      { id: "loop", module: "cascade.core.Feedback", inputs: { steps: 3 } },
      { id: "previous", module: "cascade.core.Previous", parent: "loop" },
      { id: "each", module: "cascade.geo.ForEach", parent: "loop" },
      { id: "piece", module: "cascade.geo.Piece", parent: "each" },
      { id: "move", module: "cascade.geo.Transform", parent: "each", inputs: { translate: [1, 0, 0] } },
      output("eachOut", "each"),
      output("loopOut", "loop"),
    ],
    [
      wire("given", "geometry", "loop", "initial"),
      wire("previous", "value", "each", "geometry"),
      wire("piece", "geometry", "move", "geometry"),
      wire("move", "geometry", "eachOut", "input"),
      wire("each", "geometry", "loopOut", "input"),
    ],
  );
  assert.deepEqual(run.diagnostics, []);
  assert.deepEqual(xs(graph.getOutput("loop", "result")), [3, 4, 3, 13, 14, 13]);
});

test("Feedback in For Each: every piece runs its own steps from its own start", async () => {
  given = triangles(["a", "b"]);
  const { graph, run } = await runGraph(
    [
      { id: "given", module: "project.Given" },
      { id: "each", module: "cascade.geo.ForEach" },
      { id: "piece", module: "cascade.geo.Piece", parent: "each" },
      { id: "loop", module: "cascade.core.Feedback", parent: "each" },
      { id: "previous", module: "cascade.core.Previous", parent: "loop" },
      { id: "move", module: "cascade.geo.Transform", parent: "loop", inputs: { translate: [1, 0, 0] } },
      output("loopOut", "loop"),
      output("eachOut", "each"),
    ],
    [
      wire("given", "geometry", "each", "geometry"),
      wire("piece", "geometry", "loop", "initial"),
      // The first piece takes no steps and the second takes one.
      wire("piece", "index", "loop", "steps"),
      wire("previous", "value", "move", "geometry"),
      wire("move", "geometry", "loopOut", "input"),
      wire("loop", "result", "eachOut", "input"),
    ],
  );
  assert.deepEqual(run.diagnostics, []);
  assert.deepEqual(xs(graph.getOutput("each", "geometry")), [0, 1, 0, 11, 12, 11]);
});

test("a bypassed For Each passes its geometry on and does not run its contents", async () => {
  const builder = new GeometryBuilder({ positionSize: 3 });
  for (const x of [0, 1, 2]) builder.addPoint(x, 0, 0);
  builder.addPrimitive([0, 1, 2], { closed: true });
  given = builder.build();
  body = () => null;
  bodyCalls = 0;
  const { graph, run } = await runGraph(
    [
      { id: "given", module: "project.Given" },
      { id: "each", module: "cascade.geo.ForEach", bypass: true },
      { id: "piece", module: "cascade.geo.Piece", parent: "each" },
      { id: "body", module: "project.Body", parent: "each" },
      output("out", "each"),
    ],
    [
      wire("given", "geometry", "each", "geometry"),
      wire("piece", "geometry", "body", "geometry"),
      wire("body", "result", "out", "input"),
    ],
  );
  assert.deepEqual(run.diagnostics, []);
  assert.equal(graph.getOutput("each", "geometry"), given);
  assert.equal(bodyCalls, 0);
});
