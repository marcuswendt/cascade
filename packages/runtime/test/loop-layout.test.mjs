import assert from "node:assert/strict";
import test from "node:test";

import { loopLayout, nearestLoop, loopKind } from "../dist/runtimeTopology.js";
import { readLoops } from "../dist/loopLayout.js";

/**
 * The ownership lookup for wired blocks (Loop, Loop Piece, Loop End). These
 * are probe nodes: the lookup reads only ids, parents, module ids and wires.
 */

function code(expected) {
  return (error) => error.code === expected;
}

const BOX = { container: "foreach" };

function node(id, moduleId = "project.Probe", parent, definition = {}, props = {}) {
  return { id, moduleId, parent, definition, props };
}
function wire(from, to, inputName = "geometry", kind = "data") {
  return {
    kind,
    order: 0,
    source: { nodeId: from, outputName: "geometry" },
    target: { nodeId: to, inputName },
  };
}
const START = "cascade.geo.Loop";
const PIECE = "cascade.geo.LoopPiece";
const END = "cascade.geo.LoopEnd";

/** A block: X feeds Loop L; L feeds Piece P and End E via `loop`; P feeds body B; B feeds E. */
function block(prefix = "") {
  const L = `${prefix}L`, P = `${prefix}P`, B = `${prefix}B`, E = `${prefix}E`;
  return {
    nodes: [
      node(`${prefix}X`),
      node(L, START),
      node(P, PIECE),
      node(B),
      node(E, END, undefined, {}, { mode: "pieces" }),
    ],
    connections: [
      wire(`${prefix}X`, L),
      wire(L, P, "loop"),
      wire(P, B),
      wire(B, E),
      wire(L, E, "loop"),
    ],
    ids: { L, P, B, E },
  };
}

test("a box's children are owned by the box, as before", () => {
  const box = node("box", "project.Box", undefined, BOX);
  const child = node("child", "project.Probe", "box");
  const layout = loopLayout([box, child], []);
  assert.equal(nearestLoop(child, layout)?.id, "box");
  assert.equal(nearestLoop(child, layout, "feedback"), undefined);
  assert.equal(loopKind(box), "foreach");
});

test("a block's Loop, Pieces and body are owned by its Loop End; the End and what follows are not", () => {
  const { nodes, connections, ids } = block();
  const after = node("after", "project.Probe");
  const layout = loopLayout([...nodes, after], [...connections, wire(ids.E, "after")]);
  for (const id of [ids.L, ids.P, ids.B]) assert.equal(nearestLoop(byId(nodes, id), layout)?.id, ids.E, id);
  assert.equal(nearestLoop(byId(nodes, ids.E), layout), undefined);
  assert.equal(nearestLoop(byId(nodes, "X"), layout), undefined);
  assert.equal(nearestLoop(after, layout), undefined);
});

test("a Loop End's mode decides its kind: Pieces is foreach, Feedback is feedback", () => {
  const { nodes, connections, ids } = block();
  const end = byId(nodes, ids.E);
  assert.equal(loopKind(end), "foreach");
  end.props.mode = "feedback";
  assert.equal(loopKind(end), "feedback");
  const layout = loopLayout(nodes, connections);
  assert.equal(nearestLoop(byId(nodes, ids.P), layout, "feedback")?.id, ids.E);
  assert.equal(nearestLoop(byId(nodes, ids.P), layout, "foreach"), undefined);
});

test("nested blocks: the inner block's body is owned by the inner End, and the inner End by the outer one", () => {
  const outer = block("o");
  const inner = block("i");
  // Outer body feeds the inner block's Loop, and the inner End feeds the outer body node that the outer End reads.
  const nodes = [...outer.nodes.filter((n) => n.id !== "oE"), ...inner.nodes.filter((n) => n.id !== "iX"), node("oE", END, undefined, {}, { mode: "pieces" })];
  const connections = [
    wire("oX", "oL"),
    wire("oL", "oP", "loop"),
    wire("oP", "iL"),
    wire("iL", "iP", "loop"),
    wire("iP", "iB"),
    wire("iB", "iE"),
    wire("iL", "iE", "loop"),
    wire("iE", "oB"),
    wire("oB", "oE"),
    wire("oL", "oE", "loop"),
  ];
  const layout = loopLayout(nodes, connections);
  assert.equal(nearestLoop(byId(nodes, "iB"), layout)?.id, "iE");
  assert.equal(nearestLoop(byId(nodes, "iE"), layout)?.id, "oE");
  assert.equal(nearestLoop(byId(nodes, "oB"), layout)?.id, "oE");
});

test("a block inside a box: its body is owned by the block, and the box owns the block's own parts", () => {
  const box = node("box", "project.Box", undefined, BOX);
  const { nodes, connections, ids } = block();
  const inBox = nodes.map((n) => (n.id === "X" ? n : { ...n, parent: "box" }));
  const layout = loopLayout([box, ...inBox], connections);
  assert.equal(nearestLoop(byId(inBox, ids.B), layout)?.id, ids.E);
  assert.equal(nearestLoop(byId(inBox, ids.E), layout)?.id, "box");
});

test("a Loop End with nothing wired into its loop input is refused, naming it", () => {
  const { nodes, connections, ids } = block();
  const cut = connections.filter((c) => !(c.target.nodeId === ids.E && c.target.inputName === "loop"));
  assert.throws(() => loopLayout(nodes, cut), code("runtime/loop-unpaired"));
});

test("a Loop with no Loop End is refused", () => {
  const { nodes, connections } = block();
  const noEnd = nodes.filter((n) => n.moduleId !== END);
  assert.throws(() => loopLayout(noEnd, connections.filter((c) => c.target.nodeId !== "E" && c.source.nodeId !== "E")), code("runtime/loop-no-end"));
});

test("two Loop Ends for one Loop are refused", () => {
  const { nodes, connections } = block();
  const second = node("E2", END, undefined, {}, { mode: "pieces" });
  assert.throws(
    () => loopLayout([...nodes, second], [...connections, wire("L", "E2", "loop")]),
    code("runtime/loop-two-ends"),
  );
});

test("a wire from inside a block into another block's Loop End, whose Loop is outside, is refused", () => {
  const a = block("a");
  const b = block("b");
  const nodes = [...a.nodes, ...b.nodes.filter((n) => n.id !== "bX")];
  // a's body B feeds b's End directly, so b's Loop is not inside a's body.
  const connections = [...a.connections, ...b.connections.filter((c) => c.source.nodeId !== "bX"), wire("aB", "bE")];
  assert.throws(() => loopLayout(nodes, connections), code("runtime/loop-crossed"));
});

test("passes wired from inside the block is refused, naming the node", () => {
  const { nodes, connections, ids } = block();
  assert.throws(() => loopLayout(nodes, [...connections, wire(ids.B, ids.E, "passes")]), code("runtime/loop-passes-inside"));
});

test("a trigger wire touching a block is refused", () => {
  const { nodes, connections, ids } = block();
  const trigger = wire(ids.B, "outside", "trigger", "trigger");
  assert.throws(() => loopLayout([...nodes, node("outside")], [...connections, trigger]), code("runtime/loop-trigger"));
});

test("readLoops reports a half-wired block on its own node and still lays out the good one", () => {
  const good = block("a");
  const read = (nodes, connections) => {
    const { owner, faults } = readLoops([...good.nodes, ...nodes], [...good.connections, ...connections]);
    assert.equal(owner.get("aB"), "aE");
    return { owner, faults: faults.map(({ nodeId, code }) => [nodeId, code]) };
  };
  const bad = block("b");
  const without = (from, to) => bad.connections.filter(({ source, target }) => source.nodeId !== from || target.nodeId !== to);

  const unpaired = read(bad.nodes, without("bL", "bE"));
  assert.deepEqual(unpaired.faults, [["bE", "runtime/loop-unpaired"], ["bL", "runtime/loop-no-end"]]);
  assert.equal(unpaired.owner.has("bB"), false);

  const leaving = read([...bad.nodes, node("bO")], [...bad.connections, wire("bB", "bO"), wire("bE", "bO", "other")]);
  assert.deepEqual(leaving.faults, [["bE", "runtime/loop-leaves"]]);
  assert.equal(leaving.owner.has("bB"), false);

  const doubled = read([...bad.nodes, node("bE2", END)], [...bad.connections, wire("bL", "bE2", "loop")]);
  assert.deepEqual(doubled.faults, [["bE2", "runtime/loop-two-ends"]]);
  assert.equal(doubled.owner.has("bB"), false);

  assert.deepEqual(read(bad.nodes, bad.connections).faults, []);
});

function byId(nodes, id) {
  const found = nodes.find((n) => n.id === id);
  if (!found) throw new Error(`no node ${id}`);
  return found;
}

test("a result that comes back into its own block is refused, however far round", () => {
  const a = block("a");
  const b = block("b");
  const far = readLoops([...a.nodes, node("far"), node("mix")], [...a.connections, wire("aE", "far"), wire("far", "mix"), wire("aP", "mix")]);
  assert.deepEqual(far.faults.map((each) => [each.nodeId, each.code]), [["aE", "runtime/loop-leaves"]]);
  assert.equal(far.owner.get("aB"), undefined);

  // Through a second block: each result feeds a leftover node of the other, so neither could go first.
  const each = readLoops(
    [...a.nodes, ...b.nodes, node("aRest"), node("bRest")],
    [...a.connections, ...b.connections, wire("aP", "aRest"), wire("bP", "bRest"), wire("aE", "bRest"), wire("bE", "aRest")],
  );
  assert.deepEqual(each.faults.map((fault) => fault.code), ["runtime/loop-leaves", "runtime/loop-leaves"]);
});
