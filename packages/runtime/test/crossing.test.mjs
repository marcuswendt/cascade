import assert from "node:assert/strict";
import test from "node:test";
import { MessageChannel, receiveMessageOnPort } from "node:worker_threads";

import { CascadeRuntimeError, boxGeometry, createStringAttribute, mergeGeometries, setAttribute, setGroup } from "../dist/index.js";
import { Crossing } from "../dist/crossing.js";
import { packError, unpackError } from "../dist/crossingError.js";
import { LoopPassError } from "../dist/error.js";
import { sameValue } from "../dist/pieceMemory.js";
import { settle } from "../dist/runtimeValues.js";
import { worker } from "./crossingFixtures.mjs";
import { copy, packedGeometry, solid, wedge } from "./packedFixtures.mjs";
import { geometryOf, grid } from "./volumeFixtures.mjs";

/** What goes to a worker comes back the same, and what was one object stays one. */

const box = (x = 0) => boxGeometry({ size: [1, 1, 1], center: [x, 0, 0] });
const named = () => setGroup(setAttribute(box(), "point", "name", createStringAttribute(Array.from({ length: 8 }, (_, i) => `p${i % 3}`))), "primitive", "top", [0, 2]);
/** Over the size from which a volume is remembered. */
const cloud = () => grid("cloud", { size: [20, 20, 20], data: new Float32Array(8000).fill(0.5) });
/** `sameValue` holds shapes to be one object; this compares what is in them. */
const open = (value) => (value?.packed ? { ...value, packed: Object.entries(value.packed) } : value);
const items = (values, once) => values.map((value, index) => ({ nodeId: "n", port: `p${index}`, value, once }));

/** Two sides over a real channel, without a thread. */
function pair(limit) {
  const { port1, port2 } = new MessageChannel();
  const [here, there] = [new Crossing(limit), new Crossing(limit)];
  const go = (from, to, out, into) => (values, once) => {
    const message = from.pack(items(values, once));
    out.postMessage(message);
    return { message, values: to.unpack(receiveMessageOnPort(into).message) };
  };
  return { here, there, send: go(here, there, port1, port2), back: go(there, here, port2, port1) };
}

test("a round trip through a worker is identical, and frozen again on arrival", async (t) => {
  const bare = Object.assign(Object.create(null), { a: 1 });
  const values = [
    named(), geometryOf([grid("fog"), 1, cloud()]), packedGeometry([copy(solid), 5, copy(wedge, [1, 2, 3]), copy(solid, [4, 0, 0])]),
    { kind: "scene", items: [{ geometry: box(3), look: { colour: [1, -0, 0.5] } }], lights: [] },
    { z: undefined, a: null, text: "é", list: [1, [2, []], {}], on: true }, bare, [], -0, undefined, "s",
  ].map(settle);
  const thread = worker(new Crossing());
  t.after(thread.stop);
  const sent = await thread.send(values, { ask: "again" });
  // The worker sent copies of its own, so nothing here is the original object.
  sent.values.forEach((value, index) => {
    if (index !== 5) assert.ok(sameValue(open(value), open(values[index])), `value ${index}`);
    if (typeof value === "object") assert.notEqual(value, values[index]);
  });
  assert.deepEqual(sent.facts.frozen, values.map(() => true));
  assert.equal(sent.message.frozen, "all");
  const direct = await thread.send([bare]);
  assert.ok(sameValue(direct.values[0], bare));
});

test("what was not frozen arrives not frozen", () => {
  const inner = { b: [1] };
  const outer = Object.freeze({ inner, list: Object.freeze([1, 2]) });
  const [got] = pair().send([outer]).values;
  assert.ok(sameValue(got, outer));
  assert.deepEqual([got, got.inner, got.inner.b, got.list].map(Object.isFrozen), [true, false, false, true]);
});

test("objects and memory shared in one message are shared after it", () => {
  const a = box();
  const b = setGroup(a, "primitive", "one", [1]);
  assert.equal(a.point.P.data, b.point.P.data);
  const halves = new Float32Array([1, 2, 3, 4]);
  const { values: [first, second, left, right, list] } =
    pair().send([a, b, halves.subarray(0, 2), halves.subarray(2), [a, a]], true);
  assert.equal(first.point.P.data, second.point.P.data);
  assert.equal(left.buffer, right.buffer);
  assert.deepEqual([...right], [3, 4]);
  assert.equal(list[0], first);
  assert.equal(list[1], first);
});

test("copies of one shape stay copies of one shape, in one message, across several, and there and back", async (t) => {
  const [first, second, third] = [1, 2, 3].map((x) => packedGeometry([copy(solid, [x, 0, 0])]));
  const thread = worker(new Crossing());
  t.after(thread.stop);
  await thread.send([first, second], { once: true });
  const { message, values } = await thread.send([third], { ask: "kept", once: true });
  assert.equal(message.numbered.length, 0, "the shape is not sent again");
  assert.equal(values.length, 3);
  for (const value of values) assert.equal(value.packed.shapes[0], solid);
  assert.equal(mergeGeometries([...values, first]).packed.shapes.length, 1);
});

test("a geometry sent as itself is the same object when it is a shape later", () => {
  const { send, back } = pair();
  const [shape] = send([solid]).values;
  const [packed] = send([packedGeometry([copy(solid)])], true).values;
  assert.equal(packed.packed.shapes[0], shape);
  // One this side has never seen, made there: one object here too.
  const made = box(9);
  const [one] = back([packedGeometry([copy(made)])], true).values;
  const [two] = back([packedGeometry([copy(made), copy(shape)])], true).values;
  assert.equal(one.packed.shapes[0], two.packed.shapes[0]);
  assert.equal(two.packed.shapes[1], solid);
});

test("a geometry marked once gets no number, unless the same message holds it as a shape", () => {
  const { send } = pair();
  assert.equal(send([box()], true).message.numbered.length, 0);
  const shape = box(1);
  const { message, values } = send([shape, packedGeometry([copy(shape)])], true);
  assert.equal(message.numbered.length, 1);
  assert.equal(values[0], values[1].packed.shapes[0]);
});

test("a large volume is sent once, and nothing is taken from the sender", () => {
  const { send } = pair();
  const volume = cloud();
  const [one] = send([geometryOf([volume])], true).values;
  const { message, values: [two] } = send([geometryOf([volume, 1])], true);
  assert.equal(message.numbered.length, 0);
  assert.equal(two.volumes[0], one.volumes[0]);
  assert.equal(volume.data.length, 8000);
  assert.notEqual(one.volumes[0].data.buffer, volume.data.buffer);
});

test("the table keeps to its limit and says what goes, and a returned number still works while it goes", () => {
  const { here, send, back } = pair(80_000);
  const volumes = [cloud(), cloud(), cloud(), cloud()];
  const [first, , third] = volumes.map((volume) => send([geometryOf([volume])], true).values[0]);
  const last = send([1]).message;
  assert.ok(here.bytes <= 80_000);
  assert.deepEqual([last.forget, last.numbered], [[], []]);
  // The oldest two were dropped when the third and fourth went; the other side says so in its next message.
  const answer = back([first, third], true);
  assert.deepEqual(answer.message.forgotten, [1, 2]);
  assert.notEqual(answer.values[0].volumes[0], volumes[0], "forgotten there, so it came as a new one");
  assert.ok(sameValue(answer.values[0].volumes[0], volumes[0]));
  assert.equal(answer.values[1].volumes[0], volumes[2]);
  assert.equal(send([geometryOf([volumes[0]])], true).message.numbered.length, 1, "sent again");

  // Packed before the news arrives: the number is still understood here.
  const race = pair(40_000);
  const early = cloud();
  const [there] = race.send([geometryOf([early])], true).values;
  const onItsWay = race.there.pack(items([there], true));
  assert.deepEqual(race.send([geometryOf([cloud()])], true).message.forget, [1]);
  assert.equal(race.here.unpack(structuredClone(onItsWay))[0].volumes[0], early);
});

test("a shape stays for the whole run, over the limit too, and goes after it", () => {
  const { here, there, send } = pair(2000);
  const shapes = Array.from({ length: 12 }, (_, x) => box(x));
  const got = shapes.map((shape) => send([packedGeometry([copy(shape)])], true).values[0].packed.shapes[0]);
  assert.ok(here.bytes > 2000);
  const again = send(shapes.map((shape) => packedGeometry([copy(shape)])), true);
  assert.equal(again.message.numbered.length, 0);
  again.values.forEach((value, index) => assert.equal(value.packed.shapes[0], got[index]));
  here.nextRun();
  there.nextRun();
  assert.ok(here.bytes <= 2000);
  assert.ok(send([1]).message.forget.length > 0);
});

test("a geometry goes before its shapes, and when the other side drops a shape, so does what holds it", () => {
  const holder = packedGeometry([copy(solid)]);
  const fill = ({ send }) => [solid, holder].forEach((value) => send([value]));
  const measured = pair();
  fill(measured);
  const full = pair(measured.here.bytes);
  fill(full);
  full.here.nextRun();
  assert.equal(full.send([box()]).message.forget[0], 2, "the holder, though its shape is older");

  const tiny = pair(1);
  const [theirs] = tiny.back([box(1)]).values;
  tiny.send([packedGeometry([copy(theirs)])]);
  tiny.there.nextRun();
  assert.deepEqual(tiny.back([1]).message.forget, [1]);
  assert.deepEqual(tiny.send([1]).message.forget, [1]);
});

test("a value that cannot cross is refused by node and port, and leaves the table as it was", () => {
  class Mine {}
  const loop = {};
  loop.self = loop;
  const given = new Float32Array(4);
  structuredClone(given, { transfer: [given.buffer] });
  const { here, send } = pair();
  for (const [value, what] of [
    [{ a: [0, () => 1] }, "a function at a.1"], [Symbol("s"), "a symbol"], [{ m: new Mine() }, "a Mine at m"], [new Map(), "a Map"],
    [Buffer.from("x"), "a Buffer"], [{ [Symbol("k")]: 1 }, "an object with a symbol as a key"], [loop, "an object that holds itself at self"],
    [new Uint8Array(new SharedArrayBuffer(4)), "shared memory"], [given, "an array whose memory was given away"],
  ])
    assert.throws(
      () => here.pack([{ nodeId: "a", port: "ok", value: solid }, { nodeId: "scatter", port: "points", value }]),
      (error) => error instanceof CascadeRuntimeError && error.code === "runtime/value-cannot-cross" &&
        error.message === `scatter.points cannot go to another thread: it holds ${what}.`,
      what,
    );
  assert.equal(here.bytes, 0);
  assert.equal(send([solid]).message.numbered.length, 1);
});

test("an error comes back as its own class, with its node, piece and code", async (t) => {
  const thread = worker(new Crossing());
  t.after(thread.stop);
  const trip = async (error) => unpackError(await thread.error(packError(error)));
  const cause = new CascadeRuntimeError("runtime/bad", [{ phase: "runtime", code: "runtime/bad", message: "no points", path: "x" }]);
  const pass = await trip(new LoopPassError("work failed on piece 7: no points", "work", cause, 7));
  assert.ok(pass instanceof LoopPassError);
  assert.deepEqual([pass.name, pass.message, pass.nodeId, pass.index], ["LoopPassError", "work failed on piece 7: no points", "work", 7]);
  assert.ok(pass.cause instanceof CascadeRuntimeError);
  assert.deepEqual([pass.cause.code, pass.cause.message, pass.cause.diagnostics], [cause.code, cause.message, cause.diagnostics]);
  const range = new RangeError("too long");
  const got = await trip(range);
  assert.ok(got instanceof RangeError);
  assert.equal(got.stack, range.stack);
  const other = await trip(Object.assign(new Error("gone"), { name: "AssertionFailed", code: "E1", cause: "because" }));
  assert.deepEqual([other.name, other.message, other.code, other.cause], ["AssertionFailed", "gone", "E1", "because"]);
  assert.equal(await trip("just text"), "just text");
  const circle = new Error("round");
  circle.cause = circle;
  assert.equal((await trip(circle)).cause.message, "round");
});
