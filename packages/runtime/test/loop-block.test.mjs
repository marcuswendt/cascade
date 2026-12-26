import assert from "node:assert/strict";
import test from "node:test";

import { GeometryBuilder, createRuntime, emptyGeometry, readAttribute } from "../dist/index.js";
import { createNodeRuntimeHost } from "../dist/node.js";
import { coreNodeRegistration } from "../dist/builtins/core/index.js";
import { geoNodeRegistration } from "../dist/builtins/geo/index.js";

/**
 * The open-canvas block in Pieces mode: Loop, Loop Piece and Loop End. The same
 * body in a For Each box must give the same result (the test compares them).
 * Probes stand in for the body and the geometry source; the block nodes are real.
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

let given;
probe("project.Given", { outputs: GEOMETRY }, ({ outputs }) => outputs.geometry.set(given));

/** The body: calls `body(piece, index)`; what it returns is its result. */
let body;
probe(
  "project.Body",
  { inputs: { geometry: ANY, index: ANY }, outputs: { result: { kind: "data", type: "any" } } },
  ({ inputs, outputs }) => outputs.result.set(body(inputs.geometry, inputs.index)),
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

/** Triangles ten apart along x, one per face name, with `loose` points no face uses. */
function triangles(count, loose = 0) {
  const builder = new GeometryBuilder({ positionSize: 3 });
  for (let face = 0; face < count; face += 1) {
    const first = face * 3;
    builder.addPoint(face * 10, 0, 0);
    builder.addPoint(face * 10 + 1, 0, 0);
    builder.addPoint(face * 10, 1, 0);
    builder.addPrimitive([first, first + 1, first + 2], { closed: true });
  }
  for (let point = 0; point < loose; point += 1) builder.addPoint(1000 + point, 0, 0);
  return builder.build();
}

const xs = (geometry) => Array.from({ length: geometry.pointCount }, (_, index) => readAttribute(geometry.point.P, index)[0]);

/** Given -> Loop -> Loop Piece -> Body -> Loop End, with Loop wired into the End's loop input and Loop Piece's loop input. */
async function runBlock(geometry, { props = {}, map = (piece) => piece, options } = {}) {
  given = geometry;
  body = map;
  const { graph, run } = await runGraph(
    [
      { id: "given", module: "project.Given" },
      { id: "loop", module: "cascade.geo.Loop" },
      { id: "piece", module: "cascade.geo.LoopPiece" },
      { id: "body", module: "project.Body" },
      { id: "end", module: "cascade.geo.LoopEnd", props },
    ],
    [
      wire("given", "geometry", "loop", "geometry"),
      wire("loop", "loop", "piece", "loop"),
      wire("loop", "loop", "end", "loop"),
      wire("piece", "geometry", "body", "geometry"),
      wire("piece", "index", "body", "index"),
      wire("body", "result", "end", "geometry"),
    ],
    options,
  );
  return { run, result: graph.getOutput("end", "geometry") };
}

/** The same body in a For Each box, for comparison. */
async function runBox(geometry, { props = {}, map = (piece) => piece } = {}) {
  given = geometry;
  body = map;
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
  );
  return { run, result: graph.getOutput("each", "geometry") };
}

test("a block in Pieces mode gives the same result as a For Each box with the same body", async () => {
  const geometry = triangles(4);
  const box = await runBox(geometry);
  const block = await runBlock(geometry);
  assert.deepEqual(block.run.diagnostics, []);
  assert.deepEqual(box.run.diagnostics, []);
  assert.deepEqual(xs(block.result), xs(box.result));
  assert.equal(block.result.primitiveCount, box.result.primitiveCount);
});

test("a block drops an empty piece, as a box does", async () => {
  const geometry = triangles(4);
  const dropOdd = (piece, index) => (index % 2 === 0 ? piece : emptyGeometry(3));
  const box = await runBox(geometry, { map: dropOdd });
  const block = await runBlock(geometry, { map: dropOdd });
  assert.deepEqual(xs(block.result), xs(box.result));
  assert.equal(block.result.primitiveCount, 2);
});

test("a block with no pieces gives empty geometry, not an error", async () => {
  const block = await runBlock(emptyGeometry(3));
  assert.deepEqual(block.run.diagnostics, []);
  assert.equal(block.result.pointCount, 0);
});

test("a block's body is given each piece's index and count through Loop Piece", async () => {
  const seen = [];
  await runBlock(triangles(3), { map: (piece, index) => (seen.push(index), piece) });
  assert.deepEqual(seen, [0, 1, 2]);
});

test("a block with nothing wired into its geometry input names the End", async () => {
  given = triangles(2);
  const { run } = await runGraph(
    [
      { id: "given", module: "project.Given" },
      { id: "loop", module: "cascade.geo.Loop" },
      { id: "piece", module: "cascade.geo.LoopPiece" },
      { id: "end", module: "cascade.geo.LoopEnd" },
    ],
    [
      wire("given", "geometry", "loop", "geometry"),
      wire("loop", "loop", "piece", "loop"),
      wire("loop", "loop", "end", "loop"),
    ],
  );
  const message = JSON.stringify(run.diagnostics);
  assert.match(message, /end/);
  assert.match(message, /loop-no-result|geometry input/);
});

test("Feedback mode runs the body in passes, each from the last, and Loop Piece gives the pass number and count", async () => {
  const seen = [];
  const block = await runBlock(triangles(2), {
    props: { mode: "feedback", passes: 3, pieces: "primitive" },
    map: (piece, index) => (seen.push([index, piece.pointCount]), piece),
  });
  assert.deepEqual(block.run.diagnostics, []);
  assert.deepEqual(seen.map(([index]) => index), [0, 1, 2]);
  // Pass one gets the Loop's input (two triangles); the piece settings do nothing here, so the whole geometry runs each pass.
  assert.deepEqual(seen.map(([, points]) => points), [6, 6, 6]);
  assert.equal(block.result.pointCount, 6);
});


/** Body probes for nesting: `Log` records its two numbers and passes its geometry on; `Triple` gives three triangles. */
let log = [];
probe(
  "project.Log",
  { inputs: { geometry: ANY, a: ANY, b: ANY }, outputs: { result: { kind: "data", type: "any" } } },
  ({ inputs, outputs }) => {
    log.push(`${inputs.a},${inputs.b}`);
    outputs.result.set(inputs.geometry);
  },
);
let tripleCooks = 0;
probe("project.Triple", { inputs: { geometry: ANY }, outputs: GEOMETRY }, ({ outputs }) => {
  tripleCooks += 1;
  outputs.geometry.set(triangles(3));
});

/** One loop, as a block or a box, in either mode, with one shape for wiring: feed, piece, index, sink, result. */
function loopOf(kind, mode, id, passes = 2, parent) {
  const feedback = mode === "feedback";
  if (kind === "block")
    return {
      inside: parent,
      nodes: [
        { id: `${id}L`, module: "cascade.geo.Loop", parent },
        { id: `${id}P`, module: "cascade.geo.LoopPiece", parent },
        { id: `${id}E`, module: "cascade.geo.LoopEnd", parent, props: { mode, passes, pieces: "primitive" } },
      ],
      wires: [wire(`${id}L`, "loop", `${id}P`, "loop"), wire(`${id}L`, "loop", `${id}E`, "loop")],
      feed: [`${id}L`, "geometry"],
      piece: [`${id}P`, "geometry"],
      index: [`${id}P`, "index"],
      sink: [`${id}E`, "geometry"],
      result: [`${id}E`, "geometry"],
    };
  return {
    inside: id,
    nodes: [
      feedback
        ? { id, module: "cascade.core.Feedback", parent, inputs: { steps: passes } }
        : { id, module: "cascade.geo.ForEach", parent, props: { pieces: "primitive" } },
      { id: `${id}P`, module: feedback ? "cascade.core.Previous" : "cascade.geo.Piece", parent: id },
      output(`${id}O`, id),
    ],
    wires: [],
    feed: [id, feedback ? "initial" : "geometry"],
    piece: [`${id}P`, feedback ? "value" : "geometry"],
    index: [`${id}P`, feedback ? "step" : "index"],
    sink: [`${id}O`, "input"],
    result: [id, feedback ? "result" : "geometry"],
  };
}

/** Two turns of an outer loop, each running three turns of an inner one whose body reads both indexes. */
function nested(outer, inner, feedFrom) {
  const triple = { id: "triple", module: "project.Triple", parent: feedFrom === "outer" ? outer.inside : undefined };
  return {
    nodes: [
      { id: "given", module: "project.Given" },
      ...outer.nodes,
      triple,
      ...inner.nodes,
      { id: "log", module: "project.Log", parent: inner.inside },
      // The outer body reads the outer piece again, after the inner loop has finished.
      { id: "after", module: "project.Body", parent: outer.inside },
    ],
    wires: [
      ...outer.wires,
      ...inner.wires,
      wire("given", "geometry", ...outer.feed),
      ...(feedFrom === "outer" ? [wire(...outer.piece, "triple", "geometry")] : []),
      wire("triple", "geometry", ...inner.feed),
      wire(...inner.piece, "log", "geometry"),
      wire(...outer.index, "log", "a"),
      wire(...inner.index, "log", "b"),
      wire("log", "result", ...inner.sink),
      wire(...inner.result, "after", "geometry"),
      wire(...outer.index, "after", "index"),
      wire("after", "result", ...outer.sink),
    ],
  };
}

const KINDS = [["block", "pieces"], ["block", "feedback"], ["box", "pieces"], ["box", "feedback"]];
for (const [outerKind, outerMode] of KINDS)
  for (const [innerKind, innerMode] of KINDS)
    test(`a ${innerMode} ${innerKind} in a ${outerMode} ${outerKind}: each body node reads its own loop's piece`, async () => {
      for (const feedFrom of ["outer", "outside"]) {
        given = triangles(2);
        log = [];
        tripleCooks = 0;
        const after = [];
        body = (geometry, index) => (after.push(index), geometry);
        const outer = loopOf(outerKind, outerMode, "outer", 2);
        const inner = loopOf(innerKind, innerMode, "inner", 3, outer.inside);
        const { nodes, wires } = nested(outer, inner, feedFrom);
        const { graph, run } = await runGraph(nodes, wires);
        assert.deepEqual(run.diagnostics, [], feedFrom);
        assert.deepEqual(log, ["0,0", "0,1", "0,2", "1,0", "1,1", "1,2"], feedFrom);
        assert.deepEqual(after, [0, 1], feedFrom);
        assert.equal(tripleCooks, feedFrom === "outer" ? 2 : 1, feedFrom);
        // The inner loop gives three triangles; an outer Pieces loop merges two of those.
        assert.equal(graph.getOutput(...outer.result).pointCount, outerMode === "pieces" ? 18 : 9, feedFrom);
      }
    });

test("a Loop Piece moved into a box inside its block still reads its own Loop, not the box", async () => {
  given = triangles(2);
  log = [];
  const outer = loopOf("block", "pieces", "outer");
  const inner = loopOf("box", "feedback", "inner", 3);
  const { nodes, wires } = nested(outer, inner, "outer");
  nodes.push({ id: "own", module: "cascade.geo.LoopPiece", parent: "inner" });
  const { run } = await runGraph(nodes, [
    ...wires.filter(([, [to, , input]]) => !(to === "log" && input === "a")),
    wire("outerL", "loop", "own", "loop"),
    wire("own", "index", "log", "a"),
  ]);
  assert.deepEqual(run.diagnostics, []);
  assert.deepEqual(log, ["0,0", "0,1", "0,2", "1,0", "1,1", "1,2"]);
});

test("a subnet in a block's body cooks once per piece", async () => {
  given = triangles(3);
  const seen = [];
  body = (geometry, index) => (seen.push(index), geometry);
  const loop = loopOf("block", "pieces", "a");
  const { graph, run } = await runGraph(
    [
      { id: "given", module: "project.Given" },
      ...loop.nodes,
      { id: "sub", module: "cascade.core.Subnet" },
      { id: "in", module: "cascade.core.Input", parent: "sub", props: { inputIndex: 0 } },
      { id: "body", module: "project.Body", parent: "sub" },
      output("out", "sub"),
    ],
    [
      ...loop.wires,
      wire("given", "geometry", "aL", "geometry"),
      wire("aP", "geometry", "sub", "input_0"),
      wire("aP", "index", "body", "index"),
      wire("in", "output", "body", "geometry"),
      wire("body", "result", "out", "input"),
      wire("sub", "output_0", "aE", "geometry"),
    ],
  );
  assert.deepEqual(run.diagnostics, []);
  assert.deepEqual(seen, [0, 1, 2]);
  assert.equal(graph.getOutput("aE", "geometry").pointCount, 9);
});

test("a wire that leaves a block without its Loop End, and a block split across a box, are refused", async () => {
  given = triangles(2);
  body = (geometry) => geometry;
  const loop = loopOf("block", "pieces", "a");
  const given_ = { id: "given", module: "project.Given" };
  const base = [...loop.wires, wire("given", "geometry", "aL", "geometry"), wire("aP", "geometry", "aE", "geometry")];
  await assert.rejects(
    runGraph([given_, ...loop.nodes, { id: "log", module: "project.Log" }], [...base, wire("aP", "geometry", "log", "a"), wire("aE", "geometry", "log", "geometry")]),
    { code: "runtime/loop-leaves" },
  );
  const box = loopOf("box", "pieces", "box");
  const split = loop.nodes.map((node) => (node.id === "aE" ? node : { ...node, parent: "box" }));
  await assert.rejects(runGraph([given_, ...box.nodes, ...split], base), { code: "runtime/loop-split" });
});
