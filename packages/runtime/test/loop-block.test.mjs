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
async function runBlock(geometry, { props = {}, passes = 1, map = (piece) => piece, options } = {}) {
  given = geometry;
  body = map;
  const { graph, run } = await runGraph(
    [
      { id: "given", module: "project.Given" },
      { id: "loop", module: "cascade.geo.Loop" },
      { id: "piece", module: "cascade.geo.LoopPiece" },
      { id: "body", module: "project.Body" },
      { id: "end", module: "cascade.geo.LoopEnd", props, inputs: { passes } },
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
    props: { mode: "feedback", pieces: "primitive" },
    passes: 3,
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
        { id: `${id}E`, module: "cascade.geo.LoopEnd", parent, props: { mode, pieces: "primitive" }, inputs: { passes } },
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

/** given -> block "a" -> Body, with `extra` nodes and wires beside it. */
function simpleBlock(mode, passes, extra = {}) {
  const loop = loopOf("block", mode, "a", passes);
  return [
    [{ id: "given", module: "project.Given" }, ...loop.nodes, { id: "body", module: "project.Body" }, ...(extra.nodes ?? [])],
    [
      ...loop.wires,
      wire("given", "geometry", "aL", "geometry"),
      wire("aP", "geometry", "body", "geometry"),
      wire("aP", "index", "body", "index"),
      ...(extra.result ?? [wire("body", "result", "aE", "geometry")]),
      ...(extra.wires ?? []),
    ],
  ];
}

for (const mode of ["pieces", "feedback"]) {
  const turn = mode === "pieces" ? "piece" : "step";

  test(`${mode}: a cancel during a long block stops it and sets no output`, async () => {
    given = triangles(1000);
    const controller = new AbortController();
    let calls = 0;
    body = (piece, index) => {
      calls += 1;
      // A timer, not a direct abort: it only fires if the block lets it in.
      if (index === 0) setTimeout(() => controller.abort("test cancellation"), 0);
      const until = Date.now() + 1;
      while (Date.now() < until);
      return piece;
    };
    const { graph, run } = await runGraph(...simpleBlock(mode, 1000), { signal: controller.signal });
    assert.equal(run.status, "cancelled");
    assert.ok(calls > 0 && calls < 1000, `ran ${calls} turns`);
    assert.equal(graph.getOutput("aE", "geometry"), undefined);
  });

  test(`${mode}: a cancel inside an inner block stops the outer one too, and neither sets an output`, async () => {
    given = triangles(2);
    const controller = new AbortController();
    log = [];
    let after = 0;
    body = (geometry) => ((after += 1), geometry);
    const outer = loopOf("block", mode, "outer", 2);
    const inner = loopOf("block", mode, "inner", 3);
    const { nodes, wires } = nested(outer, inner, "outer");
    nodes.push({ id: "stop", module: "project.Stop" });
    probe("project.Stop", { inputs: { geometry: ANY }, outputs: { result: { kind: "data", type: "any" } } }, ({ inputs, outputs }) => {
      controller.abort("test cancellation");
      outputs.result.set(inputs.geometry);
    });
    const { graph, run } = await runGraph(
      nodes,
      [...wires.filter(([, [to]]) => to !== "innerE" ), wire("innerL", "loop", "innerE", "loop"), wire("log", "result", "stop", "geometry"), wire("stop", "result", "innerE", "geometry")],
      { signal: controller.signal },
    );
    assert.equal(run.status, "cancelled");
    assert.deepEqual(log, ["0,0"]);
    assert.equal(after, 0);
    assert.equal(graph.getOutput("innerE", "geometry"), undefined);
    assert.equal(graph.getOutput("outerE", "geometry"), undefined);
  });

  test(`${mode}: a body node that fails is named with its ${turn}, once, also from an inner block`, async () => {
    given = triangles(3);
    body = (piece, index) => {
      if (index === 2) throw new Error("test failure");
      return piece;
    };
    const { graph, run } = await runGraph(...simpleBlock(mode, 3));
    assert.equal(run.status, "failed");
    assert.equal(run.diagnostics[0].message, `body failed on ${turn} 2: test failure`);
    assert.equal(run.diagnostics[0].path, "body");
    assert.equal(graph.getOutput("aE", "geometry"), undefined);

    given = triangles(2);
    probe("project.Fail", { inputs: { geometry: ANY }, outputs: GEOMETRY }, () => {
      throw new Error("inner failure");
    });
    const { nodes, wires } = nested(loopOf("block", mode, "outer", 2), loopOf("block", mode, "inner", 3), "outer");
    nodes.push({ id: "bad", module: "project.Fail" });
    const inner = await runGraph(nodes, [
      ...wires.filter(([, [to, , input]]) => !(to === "innerE" && input === "geometry")),
      wire("log", "result", "bad", "geometry"),
      wire("bad", "geometry", "innerE", "geometry"),
    ]);
    assert.equal(inner.run.diagnostics[0].message, `bad failed on ${turn} 0: inner failure`);
  });

  test(`${mode}: an outside node wired into the body cooks once`, async () => {
    given = triangles(4);
    log = [];
    let cooks = 0;
    probe("project.Outside", { outputs: { value: { kind: "data", type: "float" } } }, ({ outputs }) => {
      cooks += 1;
      outputs.value.set(7);
    });
    body = (geometry) => geometry;
    const { run } = await runGraph(
      ...simpleBlock(mode, 4, {
        nodes: [{ id: "outside", module: "project.Outside" }, { id: "log", module: "project.Log" }],
        result: [wire("body", "result", "log", "geometry"), wire("log", "result", "aE", "geometry")],
        wires: [wire("outside", "value", "log", "a"), wire("aP", "index", "log", "b")],
      }),
    );
    assert.deepEqual(run.diagnostics, []);
    assert.equal(cooks, 1);
    assert.deepEqual(log, ["7,0", "7,1", "7,2", "7,3"]);
  });

  test(`${mode}: targeting a node inside a block runs the whole block, and gives the last ${turn}'s value`, async () => {
    given = triangles(3);
    for (const nodeId of ["body", "aP", "aL", "aE"]) {
      const seen = [];
      body = (geometry, index) => (seen.push(index), geometry);
      const { graph, run } = await runGraph(...simpleBlock(mode, 3), { target: { kind: "node", nodeId } });
      assert.deepEqual(run.diagnostics, [], nodeId);
      assert.deepEqual(seen, [0, 1, 2], nodeId);
      assert.equal(graph.getOutput("aP", "index"), 2, nodeId);
      assert.ok(graph.getOutput("aE", "geometry"), nodeId);
    }
    // From inside an inner block, both blocks run.
    given = triangles(2);
    log = [];
    body = (geometry) => geometry;
    const { nodes, wires } = nested(loopOf("block", mode, "outer", 2), loopOf("block", mode, "inner", 3), "outer");
    const { run } = await runGraph(nodes, wires, { target: { kind: "node", nodeId: "log" } });
    assert.deepEqual(run.diagnostics, []);
    assert.equal(log.length, 6);
  });

  test(`${mode}: a leftover body node that reaches nothing does not fail the run`, async () => {
    given = triangles(3);
    body = (geometry) => geometry;
    const leftover = { nodes: [{ id: "log", module: "project.Log" }], wires: [wire("aP", "index", "log", "a")] };
    for (const [target, cooks] of [[undefined, 3], ["aE", 0], ["log", 3]]) {
      log = [];
      const { graph, run } = await runGraph(...simpleBlock(mode, 3, leftover), target && { target: { kind: "node", nodeId: target } });
      assert.deepEqual(run.diagnostics, [], target);
      assert.equal(run.status, "completed");
      assert.equal(log.length, cooks, `target ${target}`);
      assert.equal(graph.getOutput("aE", "geometry").pointCount, 9);
    }
  });

  test(`${mode}: a Cache node in the body reports its cache as off and passes each ${turn} on`, async () => {
    given = triangles(3);
    const seen = [];
    body = (geometry, index) => (seen.push(index), geometry);
    const { graph, run } = await runGraph(
      ...simpleBlock(mode, 3, {
        nodes: [{ id: "cache", module: "cascade.core.Cache" }],
        result: [wire("body", "result", "cache", "value"), wire("cache", "value", "aE", "geometry")],
      }),
    );
    assert.deepEqual(run.diagnostics, []);
    assert.deepEqual(seen, [0, 1, 2]);
    assert.equal(graph.getOutput("cache", "cache").state, "off");
    assert.match(graph.getOutput("cache", "cache").reason, /inside a loop/);
    assert.deepEqual(xs(graph.getOutput("aE", "geometry")), xs(given));
  });
}

test("a block's result that is not geometry fails, naming the End and the piece", async () => {
  given = triangles(2);
  body = (piece, index) => (index === 1 ? 7 : piece);
  const { run } = await runGraph(...simpleBlock("pieces"));
  assert.match(run.diagnostics[0].message, /aE piece 1 gave a value of type number, not geometry. Wire geometry into its geometry input/);
});

test("Feedback mode gives the same result as a Feedback box on the same graph, with an outside wire into the body", async () => {
  const cook = async (kind, passes) => {
    given = triangles(2);
    const loop = loopOf(kind, "feedback", "a", passes);
    const { graph, run } = await runGraph(
      [
        { id: "given", module: "project.Given" },
        ...loop.nodes,
        // Fed from outside: a moved copy, joined on every pass, so the result grows and depends on the order.
        { id: "outside", module: "cascade.geo.Transform", inputs: { translate: [0, 50, 0] } },
        { id: "move", module: "cascade.geo.Transform", parent: loop.inside, inputs: { translate: [0, 0, 1], rotate: [0, 0, 30] } },
        { id: "join", module: "cascade.geo.Merge", parent: loop.inside },
      ],
      [
        ...loop.wires,
        wire("given", "geometry", ...loop.feed),
        wire("given", "geometry", "outside", "geometry"),
        wire(...loop.piece, "move", "geometry"),
        wire("move", "geometry", "join", "input_0"),
        wire("outside", "geometry", "join", "input_1"),
        wire("join", "geometry", ...loop.sink),
      ],
    );
    assert.deepEqual(run.diagnostics, [], `${kind} ${passes}`);
    return graph.getOutput(...loop.result);
  };
  for (const passes of [0, 1, 4]) {
    const box = await cook("box", passes);
    const block = await cook("block", passes);
    assert.equal(block.pointCount, 6 + 6 * passes);
    assert.deepEqual([...block.point.P.data], [...box.point.P.data]);
    assert.deepEqual(block, box);
  }
});

probe("project.Four", { outputs: { value: { kind: "data", type: "int" } } }, ({ outputs }) => outputs.value.set(4));
test("passes can be wired from outside the block, and from an outer block's piece", async () => {
  given = triangles(3);
  const outer = loopOf("block", "pieces", "a");
  const inner = loopOf("block", "feedback", "b");
  const move = { id: "move", module: "cascade.geo.Transform", inputs: { translate: [0, 0, 1] } };
  const heights = async (nodes, connections, id) => {
    const { graph, run } = await runGraph([{ id: "given", module: "project.Given" }, move, ...nodes], connections);
    assert.deepEqual(run.diagnostics, []);
    const { data } = graph.getOutput(id, "geometry").point.P;
    return [2, 11, 20].map((at) => data[at]);
  };
  const body = [...inner.wires, wire(...inner.piece, "move", "geometry"), wire("move", "geometry", ...inner.sink)];
  const number = { id: "number", module: "project.Four" };
  assert.deepEqual(await heights([...inner.nodes, number], [...body, wire("given", "geometry", ...inner.feed), wire("number", "value", "bE", "passes")], "bE"), [4, 4, 4]);
  assert.deepEqual(
    await heights(
      [...outer.nodes, ...inner.nodes],
      [...outer.wires, ...body, wire("given", "geometry", ...outer.feed), wire(...outer.piece, ...inner.feed), wire(...outer.index, "bE", "passes"), wire(...inner.result, ...outer.sink)],
      "aE",
    ),
    [0, 1, 2],
  );
});

test("a bypassed Loop End passes on the Loop's geometry in either mode, and its body does not run", async () => {
  for (const mode of ["pieces", "feedback"]) {
    given = triangles(2);
    let ran = 0;
    body = (piece) => { ran += 1; return piece; };
    const { graph, run } = await runGraph(
      [
        { id: "given", module: "project.Given" },
        { id: "loop", module: "cascade.geo.Loop" },
        { id: "piece", module: "cascade.geo.LoopPiece" },
        { id: "body", module: "project.Body" },
        { id: "end", module: "cascade.geo.LoopEnd", props: { mode }, inputs: { passes: 3 }, bypass: true },
      ],
      [
        wire("given", "geometry", "loop", "geometry"),
        wire("loop", "loop", "piece", "loop"),
        [["loop", 0, "loop"], ["end", 1, "loop"]],
        wire("piece", "geometry", "body", "geometry"),
        wire("body", "result", "end", "geometry"),
      ],
    );
    assert.equal(run.status, "completed");
    assert.equal(ran, 0);
    assert.deepEqual(graph.getOutput("end", "geometry"), given);
  }
});
