import assert from "node:assert/strict";
import test from "node:test";

import { PRIMITIVE_KINDS, createGeometry, emptyGeometry } from "@cascade/contracts";

import { copyToPoints } from "../dist/geometry/copy.js";
import { mergeGeometry } from "../dist/geometry/merge.js";
import { transformGeometry3D } from "../dist/geometry/transform3d.js";
import { unpack } from "../dist/geometry/unpack.js";
import { cook, shortName, takers } from "./geometryNodes.mjs";
import { MIRROR, SKEW, copy, expanded, flat, grid, packedGeometry, solid, wedge } from "./packedFixtures.mjs";

/*
 * Packing and then unpacking gives, value for value, what copying gives.
 */

const f64 = (size, ...values) => ({ storage: "f64", size, data: Float64Array.from(values) });
const f32 = (size, ...values) => ({ storage: "f32", size, data: Float32Array.from(values) });
const i32 = (...values) => ({ storage: "i32", size: 1, data: Int32Array.from(values) });
const words = (table, ...data) => ({ storage: "string", size: 1, table, data: Int32Array.from(data) });
const mask = (...values) => Uint8Array.from(values);
const node = (name) => takers.find((item) => shortName(item) === name);

/** Two closed faces sharing an edge, an open line and a closed curve, with something on every level. */
function source(width, extra = {}) {
  const places = [[0, 0, 0.2], [2, 0, 0.5], [2.5, 1, 1.5], [0, 1, -1], [4, 0.3, 0], [4, 2, 0.7]];
  return createGeometry({
    pointCount: 6,
    point: {
      P: (width === 3 ? f32 : f64)(width, ...places.flatMap((place) => place.slice(0, width))),
      N: i32v(3, 0, 0, 1, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, -1, 0, 1, 2, 3),
      orient: f32(4, ...Array.from({ length: 6 }, (_, i) => [0.1 * i, 0.2, -0.3, 1]).flat()),
      Cd: f32(3, ...Array.from({ length: 18 }, (_, i) => i / 18)),
      label: words(["a", "b"], 0, 1, 1, 0, 1, 0),
      ...extra.point,
    },
    vertex: { uv: f64(2, ...Array.from({ length: 28 }, (_, i) => i / 7)), corner: words(["x", "y", "z"], 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1), up: f64(2, ...Array.from({ length: 28 }, (_, i) => i - 9)) },
    primitive: { v: f64(3, 1, 0, 0, 0, 2, 0, 0, 0, 3, 1, 1, 1), material: words(["glass", "brass"], 0, 1, 0, 1), ...extra.primitive },
    detail: { title: "study", box: [1, 2, 3] },
    topology: {
      vertexPoints: Int32Array.of(0, 1, 2, 3, 1, 4, 5, 2, 0, 4, 5, 0, 2, 4),
      offsets: Int32Array.of(0, 4, 8, 11, 14),
      kinds: Uint8Array.from(["poly", "mesh", "poly", "bezier"], (kind) => PRIMITIVE_KINDS.indexOf(kind)),
      closed: mask(1, 1, 0, 1),
    },
    pointGroups: { rim: mask(1, 0, 0, 1, 1, 0) },
    primitiveGroups: { front: mask(1, 0, 0, 1) },
  });
}

function i32v(size, ...values) {
  return { storage: "i32", size, data: Int32Array.from(values) };
}

/** Four points with a group on two of them. */
function target(width, attributes = {}) {
  const places = [[0, 0, 0], [5.1, -2, 1], [0.3, 7, -4], [-3, -3, 2.7]];
  return createGeometry({
    pointCount: 4,
    point: { P: f64(width, ...places.flatMap((place) => place.slice(0, width))), ...attributes },
    pointGroups: { some: mask(0, 1, 0, 1) },
  });
}

const PLACING = {
  "nothing but P": {},
  "N": { N: f64(3, 0, 0, 1, 1, 2, 3, 0, 0, -1, -1, 0.5, 0) },
  "a 2-wide N": { N: f64(2, 1, 0, 1, 2, 0, -1, -1, 0.5) },
  "N, up and pscale": { N: f64(3, 0, 0, 1, 1, 2, 3, 0, 0, -1, -1, 0.5, 0), up: f64(3, 0, 1, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1), pscale: f32(1, 1, 0.3, 2, 0) },
  "v": { v: f64(3, 0, 0, 1, 1, 2, 3, 0, 0, -1, -1, 0.5, 0) },
  "orient, rot, trans and pivot": {
    orient: f64(4, 0, 0, 0, 1, 1, 2, 3, 4, 0, 1, 0, 0, 0, 0, 0, 0),
    rot: f64(4, 0, 0, 0, 1, 0, 0, 1, 1, 1, 0, 0, 1, 0, 1, 0, 2),
    trans: f64(3, 0, 1, 0, 0, 0, 0, 3, 2, 1, 0, 0, 5),
    pivot: f64(3, 1, 0, 0, 0, 0, 0, 0.5, 0.5, 0.5, 0, 1, 0),
  },
  "uneven scale, mirrors and a flattened one": { scale: f64(3, 1, 2, 3, -1, 1, 1, -1, -2, -3, 1, 0, 1), orient: f64(4, 1, 2, 3, 4, 0, 0, 1, 1, 0, 0, 0, 1, 0, 1, 0, 1) },
  "negative pscale": { pscale: f64(1, -1, 2, -0.5, 1) },
  "a sheared, mirrored transform": { transform: f64(9, ...SKEW, ...MIRROR, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 1, 0, 0, 0.5, 0, 1) },
};
/** `Cd` and `label` are on the source as well, `Cd` with another size. */
const CARRIED = {
  Cd: f64(4, ...Array.from({ length: 16 }, (_, i) => i)),
  label: words(["p", "q"], 0, 1, 0, 1),
  heat: f32(1, 0.1, 0.2, 0.3, 0.4),
  tag: words(["red", "blue"], 1, 0, -1, 1),
};

/** Reads a packed result as copies of the one shape, then compares it unpacked. */
function same(from, to, options, note) {
  const plain = copyToPoints(from, to, options);
  const packed = copyToPoints(from, to, { ...options, pack: true });
  assert.equal(packed.primitiveCount, packed.pointCount, note);
  assert.equal(packed.packed.shapes.length, 1, note);
  assert.deepEqual(unpack(packed), plain, note);
}

test("Pack then Unpack is Copy to Points, for every placing attribute", () => {
  for (const width of [2, 3])
    for (const space of [2, 3])
      for (const [name, placing] of Object.entries(PLACING)) {
        // A flat source reads only these two, and refuses neither.
        const to = target(space, { ...placing, ...CARRIED });
        same(source(width), to, {}, `${name}, a ${width}-wide source on ${space}-wide points`);
      }
});

test("and for every option", () => {
  const placing = PLACING["uneven scale, mirrors and a flattened one"];
  for (const width of [2, 3])
    for (const options of [
      { targetGroup: "some" },
      { useTargetOrientations: false },
      { transferTargetAttributes: false },
      { copyNumberAttribute: "" },
      { copyNumberAttribute: "which" },
    ])
      for (const numbered of [false, true])
        same(
          source(width, numbered ? { primitive: { copynum: i32(7, 8, 9, 10), which: f64(2, 1, 2, 3, 4, 5, 6, 7, 8) } } : {}),
          target(3, { ...placing, ...CARRIED }),
          options,
          `${JSON.stringify(options)}, ${width} wide, ${numbered}`,
        );
});

test("and for one target point, none, and a source of bare points", () => {
  const cloud = createGeometry({ pointCount: 2, point: { P: f64(3, 1, 2, 3, 4, 5, 6) } });
  same(cloud, target(3, CARRIED), {});
  same(source(3), createGeometry({ pointCount: 1, point: { P: f64(3, 1, 2, 3) } }), {});
  for (const options of [{}, { pack: true }]) {
    assert.deepEqual(copyToPoints(source(3), emptyGeometry(3), options), emptyGeometry(3));
    assert.deepEqual(copyToPoints(emptyGeometry(2), target(3), options), emptyGeometry(2));
  }
});

test("the packed result is one shared shape and a place for each point", () => {
  const from = source(3);
  const packed = copyToPoints(from, target(3, { ...PLACING.N, ...CARRIED }), { pack: true, targetGroup: "some" });
  assert.equal(packed.packed.shapes[0], from, "the source was copied");
  assert.deepEqual([...packed.point.P.data], [5.1, -2, 1, -3, -3, 2.7]);
  assert.deepEqual([...packed.primitive.copynum.data], [1, 3]);
  assert.deepEqual(Object.keys(packed.point).sort(), ["P", "heat", "tag"], "the source's own Cd and label stay with it");
  assert.deepEqual([...packed.point.heat.data], [...f32(1, 0.2, 0.4).data]);
});

test("a source of packed copies is placed the same way with Pack on", () => {
  const from = packedGeometry([copy(solid, [1, 2, 0], SKEW), 0, copy(wedge)]);
  const to = target(3, PLACING.N);
  assert.deepEqual(copyToPoints(from, to, { pack: true }), copyToPoints(from, to));
});

test("ordinary geometry around the copies keeps its place and values", () => {
  const to = target(3, { ...PLACING.N, ...CARRIED });
  const loose = mergeGeometry(source(3, { primitive: { Cd: f64(3, ...Array(12).fill(0.5)) } }));
  const before = transformGeometry3D(loose, [...SKEW.slice(0, 3), 0, ...SKEW.slice(3, 6), 0, ...SKEW.slice(6), 0, 1, 2, 3, 1]);
  const own = source(3, { primitive: { Cd: f32(3, ...Array(12).fill(0.25)) } });
  const bare = source(3);
  const join = (options) =>
    mergeGeometry(before, copyToPoints(own, to, options), loose, copyToPoints(bare, to, { ...options, copyNumberAttribute: "" }));
  const [packed, plain] = [unpack(join({ pack: true })), join({})];
  // A packed copy's place is f64, and so is what it is merged with.
  const wide = ({ point: { P, ...point }, ...rest }) => ({ ...rest, point, P: { size: P.size, data: Array.from(P.data) } });
  assert.deepEqual(wide(packed), wide(plain));
});

test("moving the packed copies and then unpacking is moving the copies", () => {
  // Not a flattened copy: a face without area has no winding to keep.
  const to = target(3, { scale: f64(3, 1, 2, 3, -1, 1, 1, -1, -2, -3, 1, 0.5, 1) });
  for (const linear of [[0, 1, 0, -1, 0, 0, 0, 0, 1], MIRROR]) {
    const matrix = [...linear.slice(0, 3), 0, ...linear.slice(3, 6), 0, ...linear.slice(6), 0, 4, 5, 6, 1];
    // P is moved twice in f32 one way and once the other, so the source here is f64.
    const from = createGeometry({ ...source(3), point: { P: f64(3, 0, 0, 0, 1, 0, 2, 3, 1, 1, 0, 1, 0, 4, 0, 0, 4, 2, 1) } });
    const packed = unpack(transformGeometry3D(copyToPoints(from, to, { pack: true }), matrix));
    const plain = transformGeometry3D(copyToPoints(from, to), matrix);
    assert.deepEqual(packed.topology, plain.topology);
    plain.point.P.data.forEach((value, index) => assert.ok(Math.abs(value - packed.point.P.data[index]) < 1e-12));
  }
});

test("a mirror reverses closed solid faces and leaves flat ones", () => {
  const points = (shape, width) => [...unpack(packedGeometry([copy(shape, [0, 0, 0], MIRROR)], {}, width)).topology.vertexPoints];
  assert.deepEqual(points(solid, 3), [0, 2, 1]);
  assert.deepEqual(points(flat, 2), [0, 1, 2]);
});

test("a copy's own groups and attributes reach every element of its shape", () => {
  const geometry = packedGeometry([copy(solid), 5, copy(wedge)], {
    vertex: { w: i32(1, 2, 3, 4, 5) },
    primitive: { id: words(["one", "two", "three"], 0, 1, 2) },
    pointGroups: { chosen: mask(0, 0, 0, 0, 1) },
    primitiveGroups: { last: mask(0, 0, 1) },
    detail: { seed: 4 },
  });
  const result = unpack(geometry);
  assert.deepEqual([...result.vertex.w.data], [1, 1, 1, 2, 3, 4, 5, 5, 5]);
  assert.deepEqual(result.primitive.id, words(["one", "two", "three"], 0, 1, 2));
  assert.deepEqual([...result.pointGroups.chosen], [0, 0, 0, 0, 0, 0, 1, 1, 1]);
  assert.deepEqual([...result.primitiveGroups.last], [0, 0, 1]);
  assert.deepEqual(result.detail, { seed: 4 });
  assert.deepEqual(expanded(result), expanded(geometry));
});

test("two copies on one point, and a face on it too", () => {
  const packed = PRIMITIVE_KINDS.indexOf("packed");
  const geometry = createGeometry({
    pointCount: 3,
    point: { P: f64(3, 1, 1, 1, 2, 0, 0, 0, 2, 0) },
    topology: {
      vertexPoints: Int32Array.of(0, 0, 1, 2, 0),
      offsets: Int32Array.of(0, 1, 4, 5),
      kinds: Uint8Array.of(packed, 0, packed),
      closed: mask(0, 1, 0),
    },
    packed: { shapes: [solid, wedge], shape: Int32Array.of(0, 1), transforms: Float64Array.of(...SKEW, ...MIRROR) },
  });
  const result = unpack(geometry);
  assert.equal(result.pointCount, 9);
  // The mirrored copy is wound the other way, so its corners are compared as a set.
  const sorted = (corners) => corners.map((faces) => faces.map(String).sort());
  assert.deepEqual(sorted(expanded(result)), sorted(expanded(geometry)));
});

test("Unpack hands back geometry without packed copies, and keeps volumes", async () => {
  const plain = source(3);
  assert.equal(unpack(plain), plain);
  const cooked = await cook(node("geo.Unpack"), { geometry: plain });
  assert.equal(cooked.geometry, plain);
  const volume = grid("fog");
  const mixed = await cook(node("geo.Unpack"), { geometry: packedGeometry([copy(solid), volume, 3]) });
  assert.equal(mixed.geometry.volumes[0], volume);
  assert.deepEqual([...mixed.geometry.topology.kinds].map((kind) => PRIMITIVE_KINDS[kind]), ["poly", "volume", "poly"]);
});

test("Unpack refuses a result too large to hold, with its counts", () => {
  const count = 300_000;
  const heavy = createGeometry({ pointCount: 1000, point: { P: f64(3, ...new Array(3000).fill(1)) } });
  const many = createGeometry({ pointCount: count, point: { P: { storage: "f64", size: 3, data: new Float64Array(count * 3) } } });
  assert.throws(() => unpack(copyToPoints(heavy, many, { pack: true })), {
    message: /^geometry\/unpack-size: unpacking 300,000 copies would make 300,000,000 points and 0 faces, about 6\.7 GB/,
  });
});

test("the node packs only when asked", async () => {
  const inputs = { source: source(3), target: target(3, PLACING.N) };
  const plain = await cook(node("geo.CopyToPoints"), inputs);
  assert.equal(plain.geometry.packed, undefined);
  const { geometry } = await cook(node("geo.CopyToPoints"), inputs, { pack: true });
  assert.equal(geometry.primitiveCount, 4);
  const unpacked = await cook(node("geo.Unpack"), { geometry });
  assert.deepEqual(unpacked.geometry, plain.geometry);
});
