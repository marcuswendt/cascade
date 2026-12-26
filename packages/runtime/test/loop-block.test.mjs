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

