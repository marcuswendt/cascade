import assert from "node:assert/strict";
import test from "node:test";

import {
  GeometryBuilder,
  boxGeometry,
  emptyGeometry,
  groupIndices,
  mergePieces,
  primitivePoints,
  readAttribute,
  splitPieces,
} from "../dist/index.js";

const values = (geometry, level, name) =>
  Array.from({ length: geometry[`${level}Count`] }, (_, index) => readAttribute(geometry[level][name], index));
const xs = (geometry) => values(geometry, "point", "P").map(([x]) => x);
const counts = (pieces) => pieces.map((piece) => [piece.pointCount, piece.primitiveCount]);

/** Points at x = 0, 1, 2, … and faces over them. */
function mesh(pointCount, faces, options = { closed: true }) {
  const builder = new GeometryBuilder({ positionSize: 3 });
  for (let point = 0; point < pointCount; point += 1) builder.addPoint(point, point % 2, 0);
  for (const face of faces) builder.addPrimitive(face, options);
  return builder;
}

/** Everything a reader can see, with strings resolved: a string table's order is not content. */
function content(geometry) {
  const level = (name) => Object.fromEntries(Object.keys(geometry[name]).map((key) => {
    const { storage, size } = geometry[name][key];
    return [key, { storage, size, values: values(geometry, name, key) }];
  }));
  const groups = (set) => Object.fromEntries(Object.entries(set).map(([name, mask]) => [name, [...mask]]));
  const { vertexPoints, offsets, kinds, closed } = geometry.topology;
  return {
    point: level("point"),
    vertex: level("vertex"),
    primitive: level("primitive"),
    detail: geometry.detail,
    topology: [vertexPoints, offsets, kinds, closed].map((array) => [...array]),
    pointGroups: groups(geometry.pointGroups),
    primitiveGroups: groups(geometry.primitiveGroups),
  };
}

/** `count` separate triangles with an attribute of every kind, groups and detail. */
function triangles(count) {
  const builder = mesh(count * 3, Array.from({ length: count }, (_, face) => [face * 3, face * 3 + 1, face * 3 + 2]));
  builder.setNumericAttribute("point", "id", Array.from({ length: count * 3 }, (_, index) => index), 1, "i32");
  builder.setNumericAttribute("vertex", "uv", Array.from({ length: count * 6 }, (_, index) => index / 2), 2);
  builder.setStringAttribute("primitive", "name", Array.from({ length: count }, (_, index) => `leaf${index}`));
  builder.setDetail("source", "test");
  for (let face = 0; face < count; face += 2) builder.addToPrimitiveGroup("even", face);
  builder.addToPointGroup("first", 0);
  return builder.build();
}

test("connected pieces share a point, or only an edge", () => {
  const touching = mesh(7, [[0, 1, 2, 3], [2, 4, 5, 6]]).build();
  assert.deepEqual(counts(splitPieces(touching, { kind: "connected" })), [[7, 2]]);
  assert.deepEqual(counts(splitPieces(touching, { kind: "connected", by: "edge" })), [[4, 1], [4, 1]], "the shared point is in both");
  assert.deepEqual(counts(splitPieces(boxGeometry(), { kind: "connected", by: "edge" })), [[8, 6]]);
});

test("connected pieces are numbered by first appearance and keep their order", () => {
  const pieces = splitPieces(mesh(9, [[6, 7, 8], [0, 1, 2], [8, 7, 5]]).build(), { kind: "connected" });
  assert.deepEqual(pieces.map(xs), [[5, 6, 7, 8], [0, 1, 2], [3], [4]], "loose points follow, one piece each");
  assert.deepEqual([...primitivePoints(pieces[0], 0)], [1, 2, 3]);
  assert.deepEqual([...primitivePoints(pieces[0], 1)], [3, 2, 0]);
});

test("primitive pieces are one primitive each and leave loose points out", () => {
  const pieces = splitPieces(mesh(6, [[0, 1, 2], [2, 1, 3]]).build(), { kind: "primitive" });
  assert.deepEqual(pieces.map(xs), [[0, 1, 2], [1, 2, 3]]);
  assert.deepEqual([...primitivePoints(pieces[1], 0)], [1, 0, 2]);
});

test("attribute pieces read primitives before points", () => {
  const builder = mesh(10, [[0, 1, 2], [3, 4, 5], [6, 7, 8]]);
  builder.setStringAttribute("primitive", "part", ["b", "a", "b"]);
  builder.setNumericAttribute("point", "part", new Array(10).fill(0));
  const pieces = splitPieces(builder.build(), { kind: "attribute", attribute: "part" });
  assert.deepEqual(pieces.map((piece) => values(piece, "primitive", "part")), [["b", "b"], ["a"]]);
  assert.deepEqual(pieces.map(xs), [[0, 1, 2, 6, 7, 8], [3, 4, 5]], "loose point 9 has no primitive value");
});

test("by a point attribute, a mixed primitive follows its first point and loose points their own value", () => {
  const builder = mesh(8, [[0, 1, 2], [3, 2, 4]]);
  builder.setNumericAttribute("point", "side", [1, 1, 1, 2, 2, 2, 1, 3]);
  const pieces = splitPieces(builder.build(), { kind: "attribute", attribute: "side" });
  assert.deepEqual(pieces.map(xs), [[0, 1, 2, 6], [2, 3, 4, 5], [7]]);
  assert.deepEqual(pieces.map((piece) => piece.primitiveCount), [1, 1, 0]);
});

test("a vector attribute splits by its whole value", () => {
  const builder = mesh(9, [[0, 1, 2], [3, 4, 5], [6, 7, 8]]);
  builder.setNumericAttribute("primitive", "Cd", [1, 0, 0, 1, 0, 1, 1, 0, 0], 3);
  assert.deepEqual(counts(splitPieces(builder.build(), { kind: "attribute", attribute: "Cd" })), [[6, 2], [3, 1]]);
});

test("every piece keeps attributes, groups and detail", () => {
  const second = splitPieces(triangles(3), { kind: "connected" })[1];
  assert.deepEqual(values(second, "point", "id"), [3, 4, 5]);
  assert.equal(second.point.id.storage, "i32");
  assert.deepEqual(values(second, "vertex", "uv"), [[3, 3.5], [4, 4.5], [5, 5.5]]);
  assert.deepEqual(values(second, "primitive", "name"), ["leaf1"]);
  assert.deepEqual(second.primitive.name.table, ["leaf1"], "the table holds only this piece's strings");
  assert.deepEqual(second.detail, { source: "test" });
  assert.deepEqual(groupIndices(second.primitiveGroups.even), []);
  assert.deepEqual(groupIndices(second.pointGroups.first), []);
});

test("curves split like any other primitive", () => {
  const builder = mesh(8, [[0, 1, 2, 3], [4, 5, 6, 7]], { kind: "bezier" });
  const geometry = builder.build();
  for (const kind of ["connected", "primitive"]) {
    const pieces = splitPieces(geometry, { kind });
    assert.deepEqual(counts(pieces), [[4, 1], [4, 1]]);
    assert.deepEqual(content(mergePieces(pieces, geometry)), content(geometry));
  }
});

test("empty geometry has no pieces; a missing attribute is an error on anything else", () => {
  for (const kind of ["connected", "attribute", "primitive"])
    assert.deepEqual(splitPieces(emptyGeometry(3), { kind, attribute: "nope" }), []);
  assert.throws(() => splitPieces(triangles(1), { kind: "attribute", attribute: "nope" }), /piece-attribute.*"nope"/);
  assert.throws(() => splitPieces(triangles(1), { kind: "attribute" }), /piece-attribute/);
});

test("split then merge gives the same geometry back", () => {
  const geometry = triangles(5);
  for (const options of [{ kind: "connected" }, { kind: "connected", by: "edge" }, { kind: "primitive" }, { kind: "attribute", attribute: "name" }])
    assert.deepEqual(content(mergePieces(splitPieces(geometry, options), geometry)), content(geometry), JSON.stringify(options));
  const whole = boxGeometry();
  assert.deepEqual(content(mergePieces(splitPieces(whole, { kind: "connected" }), whole)), content(whole));
});

test("merging no pieces keeps the source's attributes, groups and detail", () => {
  const source = triangles(2);
  const empty = mergePieces([], source);
  assert.deepEqual([empty.pointCount, empty.vertexCount, empty.primitiveCount], [0, 0, 0]);
  for (const level of ["point", "vertex", "primitive"]) assert.deepEqual(Object.keys(empty[level]), Object.keys(source[level]));
  assert.equal(empty.point.P.size, 3);
  assert.deepEqual(Object.keys(empty.primitiveGroups), ["even"]);
  assert.deepEqual(empty.detail, source.detail);
});

/**
 * Work done by `run`, counted instead of timed: every element of every typed
 * array it creates, plus every read of the arrays in `watched`.
 */
function countWork(geometry, run) {
  let work = 0;
  const watch = (array) => new Proxy(array, {
    get(target, key) {
      if (typeof key === "string" && /^\d+$/.test(key)) work += 1;
      const value = Reflect.get(target, key, target);
      if (typeof value !== "function" || key === "constructor") return value;
      // A built-in method walks the array itself, out of sight of this trap.
      return (...args) => { work += target.length; return value.apply(target, args); };
    },
  });
  const set = (attributes) => Object.fromEntries(Object.entries(attributes).map(([name, attribute]) =>
    [name, { ...attribute, data: watch(attribute.data), ...(attribute.table ? { table: watch(attribute.table) } : {}) }]));
  const groups = (masks) => Object.fromEntries(Object.entries(masks).map(([name, mask]) => [name, watch(mask)]));
  const watched = {
    ...geometry,
    point: set(geometry.point),
    vertex: set(geometry.vertex),
    primitive: set(geometry.primitive),
    topology: Object.fromEntries(Object.entries(geometry.topology).map(([name, array]) => [name, watch(array)])),
    pointGroups: groups(geometry.pointGroups),
    primitiveGroups: groups(geometry.primitiveGroups),
  };
  const names = ["Int32Array", "Uint8Array", "Float32Array", "Float64Array"];
  const originals = names.map((name) => globalThis[name]);
  names.forEach((name, index) => {
    globalThis[name] = new Proxy(originals[index], {
      construct(target, args, newTarget) {
        const array = Reflect.construct(target, args, newTarget);
        work += array.length;
        return array;
      },
    });
  });
  try {
    run(watched);
  } finally {
    names.forEach((name, index) => { globalThis[name] = originals[index]; });
  }
  return work;
}

test("splitting eight times the pieces is eight times the work, not sixty-four", () => {
  const small = triangles(50);
  const large = triangles(400);
  for (const options of [{ kind: "connected" }, { kind: "connected", by: "edge" }, { kind: "primitive" }, { kind: "attribute", attribute: "name" }]) {
    const measure = (geometry, count) => countWork(geometry, (watched) => assert.equal(splitPieces(watched, options).length, count));
    const ratio = measure(large, 400) / measure(small, 50);
    assert.ok(ratio > 7 && ratio < 9, `${JSON.stringify(options)}: ${ratio} times the work`);
  }
});
