import assert from "node:assert/strict";
import test from "node:test";

import { analyseMesh, boxGeometry, getPosition, importModel, primitivePoints, readAttribute, sphereGeometry } from "../dist/index.js";
import { geoNodeRegistrations } from "../dist/builtins/geo/index.js";

const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-6, `${message ?? "value"}: ${actual} is not ${expected}`);
const text = (value) => new TextEncoder().encode(value);

/** Triangles of three points each, fanned from the faces of a geometry. */
function trianglesOf(geometry, { flip = () => false, move = [0, 0, 0], scale = 1 } = {}) {
  const triangles = [];
  for (let face = 0; face < geometry.primitiveCount; face += 1) {
    const points = primitivePoints(geometry, face).map((point) => getPosition(geometry, point).map((value, axis) => value * scale + move[axis]));
    for (let corner = 2; corner < points.length; corner += 1) {
      const triangle = [points[0], points[corner - 1], points[corner]];
      triangles.push(flip(triangles.length) ? triangle.reverse() : triangle);
    }
  }
  return triangles;
}

function binaryStl(triangles, header = "") {
  const bytes = new Uint8Array(84 + triangles.length * 50);
  bytes.set(text(header).subarray(0, 80));
  const view = new DataView(bytes.buffer);
  view.setUint32(80, triangles.length, true);
  triangles.flat(2).forEach((value, index) => view.setFloat32(84 + Math.floor(index / 9) * 50 + 12 + (index % 9) * 4, value, true));
  return bytes;
}

const asciiStl = (triangles) => text(`solid part vertex\n${triangles.map((triangle) =>
  `  facet normal 0 0 0\n    outer loop\n${triangle.map((point) => `      vertex ${point.join(" ")}\n`).join("")}    endloop\n  endfacet\n`).join("")}endsolid part\n`);

function assertSolid(geometry, volume, points) {
  const analysis = analyseMesh(geometry);
  assert.deepEqual(analysis.problems, []);
  assert.equal(analysis.winding, "outward");
  near(analysis.volume, volume, "volume");
  if (points !== undefined) assert.equal(geometry.pointCount, points);
}

test("STL, binary and text, becomes a solid over shared points", () => {
  const box = trianglesOf(boxGeometry());
  for (const bytes of [binaryStl(box), binaryStl(box, "solid but binary"), asciiStl(box), text(new TextDecoder().decode(asciiStl(box)).replaceAll("\n", "\r\n").toUpperCase())])
    assertSolid(importModel(bytes), 1, 8);
  // At an odd place in a larger buffer, as a Node file read can be.
  const shifted = new Uint8Array(binaryStl(box).length + 3);
  shifted.set(binaryStl(box), 3);
  assertSolid(importModel(shifted.subarray(3)), 1, 8);
  // Bytes left over after the last triangle.
  assertSolid(importModel(Uint8Array.from([...binaryStl(box), 0, 0])), 1, 8);
});

test("Model import turns faces outwards, and leaves a hollow facing in", () => {
  const ball = sphereGeometry();
  const volume = analyseMesh(ball).volume;
  const triangles = trianglesOf(ball);
  const inwards = importModel(binaryStl(trianglesOf(ball, { flip: () => true })));
  assert.equal(analyseMesh(inwards).winding, "outward");
  assert.equal(analyseMesh(importModel(binaryStl(trianglesOf(ball, { flip: (index) => index % 3 === 0 })))).winding, "outward");
  near(Math.abs(analyseMesh(inwards).volume / volume - 1) < 1e-3 ? 0 : 1, 0);
  assert.equal(inwards.primitiveCount, triangles.filter((triangle) => new Set(triangle.map(String)).size === 3).length);

  const outer = trianglesOf(boxGeometry(), { scale: 4 });
  const hollow = trianglesOf(boxGeometry(), { flip: () => true });
  assertSolid(importModel(asciiStl([...outer, ...hollow])), 63);
  // The same file inside out, and two parts of which one is.
  assertSolid(importModel(asciiStl([...outer, ...hollow].map((triangle) => triangle.toReversed()))), 63);
  assertSolid(importModel(asciiStl([...outer, ...trianglesOf(boxGeometry(), { flip: () => true, move: [9, 0, 0] })])), 65);
  assertSolid(importModel(asciiStl([...outer.map((triangle) => triangle.toReversed()), ...trianglesOf(boxGeometry(), { move: [9, 0, 0] })])), 65);
});

test("Weld Distance closes near misses, slivers go, holes stay, and Z up turns to Y up", () => {
  const loose = trianglesOf(boxGeometry()).map((triangle, index) => triangle.map((point) => point.map((value) => value + (index % 2) * 1e-4)));
  assert.equal(analyseMesh(importModel(asciiStl(loose))).closed, false);
  const welded = importModel(asciiStl(loose), { weldDistance: 1e-3 });
  assert.equal(analyseMesh(welded).solid, true);
  assert.equal(welded.pointCount, 8);
  assert.throws(() => importModel(asciiStl(loose), { weldDistance: -1 }), /zero or more/);

  const box = trianglesOf(boxGeometry());
  assertSolid(importModel(asciiStl([...box, [[0, 0, 0], [0, 0, 0], [1, 1, 1]]])), 1, 8);
  assert.equal(analyseMesh(importModel(asciiStl(box.slice(1)))).openEdges, 3);

  const tall = box.map((triangle) => triangle.map(([x, y, z]) => [x, y, z * 5]));
  const { bounds } = analyseMesh(importModel(asciiStl(tall), { zUp: true }));
  assert.deepEqual(bounds.max.map((value, axis) => value - bounds.min[axis]), [1, 5, 1]);
  assertSolid(importModel(asciiStl(tall), { zUp: true }), 5, 8);
});

test("A broken STL is refused with what is wrong", () => {
  const box = trianglesOf(boxGeometry());
  const lying = binaryStl(box);
  new DataView(lying.buffer).setUint32(80, 0xffffffff, true);
  assert.throws(() => importModel(lying), /says it has 4294967295 triangles but only holds 12/);
  assert.throws(() => importModel(binaryStl(box).subarray(0, 300)), /only holds 4/);
  assert.throws(() => importModel(new Uint8Array(10)), /shorter than its header/);
  assert.throws(() => importModel(binaryStl([[[0, 0, 0], [NaN, 0, 0], [0, 1, 0]]])), /finite/);
  assert.throws(() => importModel(text("solid x\nfacet\nouter loop\nvertex 0 0 0\nvertex 1 0\n")), /Line 5 .* not a vertex/);
  assert.throws(() => importModel(text("solid x\nfacet\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nendloop\n")), /Line 6 .* fewer than three/);
  assert.throws(() => importModel(text("solid x\nfacet\nouter loop\nvertex 0 0 0\n")), /stops in the middle/);
  assert.throws(() => importModel(text("hello")), /model-format/);
  assert.equal(importModel(text("solid empty\nendsolid empty\n")).primitiveCount, 0);
});

test("ModelFile reads through the assets capability, and an empty path is an empty geometry", async () => {
  const registration = geoNodeRegistrations.find(({ moduleId }) => moduleId === "cascade.geo.ModelFile");
  const execute = await registration.loadExecute();
  const cook = async (file) => {
    let made;
    const read = [];
    await execute({
      inputs: {},
      props: { file, weldDistance: 0, zUp: false },
      signal: new AbortController().signal,
      capabilities: { assets: { read: async ({ path }) => { read.push(path); return binaryStl(trianglesOf(boxGeometry())); } } },
      outputs: { geometry: { set: (value) => { made = value; } } },
    });
    return { made, read };
  };
  assert.deepEqual((await cook("")).read, []);
  assert.equal((await cook("")).made.pointCount, 0);
  const { made, read } = await cook(" models/box.stl ");
  assert.deepEqual(read, ["models/box.stl"]);
  assertSolid(made, 1, 8);
});

/** A unit cube of quads; the last face is wound the wrong way and counts back from the end. */
const objBox = `# a box
mtllib ../../secret.mtl
o Crate
v 0 0 0 1 0 0
v 1 0 0
v 1 1 0
v 0 1 0
v 0 0 1
v 1 0 1
v 1 1 1
v 0 1 1
vt 0.25 0.75
vn 0 0 -2
usemtl Wood
f 1/1/1 4/1/1 3/1/1 2/1/1
f 5 6 7 8
f 1 2 6 5
g Side
f 2 3 7 \\
  6
f 3 4 8 7
f -8 -4 -1 -5
`;

test("OBJ keeps its polygons, normals, colours and names, and mends the winding", () => {
  const box = importModel(text(objBox));
  assertSolid(box, 1, 8);
  assert.equal(box.primitiveCount, 6);
  assert.deepEqual(readAttribute(box.primitive.name, 0), "Crate");
  assert.deepEqual(readAttribute(box.primitive.name, 5), "Side");
  assert.deepEqual(readAttribute(box.primitive.material, 5), "Wood");
  assert.deepEqual(readAttribute(box.vertex.N, 0), [0, 0, -1]);
  assert.deepEqual(readAttribute(box.vertex.N, 4), [0, 0, 1], "a face without normals gets its own");
  assert.deepEqual(readAttribute(box.vertex.N, 20), [-1, 0, 0]);
  assert.deepEqual(readAttribute(box.vertex.uv, 0), [0.25, 0.75]);
  assert.deepEqual(readAttribute(box.vertex.Cd, 0), [1, 0, 0, 1]);
  assert.deepEqual(readAttribute(box.vertex.Cd, 1), [1, 1, 1, 1]);
});

test("OBJ boxes that touch along an edge keep their own points", () => {
  const plain = objBox.replace("v 0 0 0 1 0 0", "v 0 0 0").split("\n").filter((line) => /^(v|f|  6) /.test(line) || line === "  6").join("\n").replace("f 1/1/1 4/1/1 3/1/1 2/1/1", "f 1 4 3 2").replace("f -8 -4 -1 -5", "f 1 5 8 4");
  const second = plain.replace(/^v (\d) (\d) (\d)$/gm, (_, x, y, z) => `v ${+x + 1} ${+y + 1} ${z}`).replace(/^f .*(\n  6)?$/gm, (line) => line.replace(/\d+/g, (value) => +value + 8));
  assertSolid(importModel(text(plain + "\n" + second)), 2, 16);
});

test("A broken OBJ is refused with the line", () => {
  for (const [body, message] of [
    ["v 0 0 0\nv 1 0 0\nf 1 2 3", /Line 3 .* names 3, but there are 2/],
    ["v 0 0 0\nf 0 1 1", /Line 2 .* names 0/],
    ["v 0 0 0\nf -2 1 1", /Line 2 .* names -2/],
    ["v 0 0 0\nf 1.5 1 1", /names 1.5/],
    ["v 0 0 0\nf 1/9 1 1", /names 9, but there are 0/],
    ["v 0 0\n", /needs 3 numbers/],
    ["v 0 0 1e999\n", /needs 3 numbers/],
    ["v 0 0 0\nf 1 1", /fewer than three/],
    ["v 0 0 0\n", /no faces/],
  ]) assert.throws(() => importModel(text(body)), message);
});

/** One cube split into six quads of four points, as exporters split it at hard edges. */
function glb(change = () => {}, { uint8 = false } = {}) {
  const box = boxGeometry();
  const places = [], normals = [], indices = [];
  for (let face = 0; face < 6; face += 1) {
    const points = primitivePoints(box, face).map((point) => getPosition(box, point));
    const [a, b, c] = points;
    const [u, v] = [b.map((value, axis) => value - a[axis]), c.map((value, axis) => value - a[axis])];
    const first = places.length / 3;
    for (const point of points) { places.push(...point); normals.push(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]); }
    indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
  }
  const bin = new Uint8Array(24 * 24 + 72);
  const view = new DataView(bin.buffer);
  [...places, ...normals].forEach((value, index) => view.setFloat32(index * 4, value, true));
  indices.forEach((value, index) => (uint8 ? view.setUint8(576 + index, value) : view.setUint16(576 + index * 2, value, true)));
  const json = {
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: "Holder", children: [1], translation: [5, 0, 0] }, { name: "Part", mesh: 0, scale: [2, 1, 1] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ name: "Steel" }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 24, type: "VEC3" }, { bufferView: 0, byteOffset: 288, componentType: 5126, count: 24, type: "VEC3" }, { bufferView: 1, componentType: uint8 ? 5121 : 5123, count: 36, type: "SCALAR" }],
    bufferViews: [{ buffer: 0, byteLength: 576 }, { buffer: 0, byteOffset: 576, byteLength: 72 }],
    buffers: [{ byteLength: bin.length }],
  };
  change(json);
  let body = JSON.stringify(json);
  body = text(body.padEnd(Math.ceil(body.length / 4) * 4));
  const file = new Uint8Array(12 + 8 + body.length + 8 + bin.length);
  const head = new DataView(file.buffer);
  [0x46546c67, 2, file.length, body.length, 0x4e4f534a].forEach((value, index) => head.setUint32(index * 4, value, true));
  file.set(body, 20);
  head.setUint32(20 + body.length, bin.length, true);
  head.setUint32(24 + body.length, 0x004e4942, true);
  file.set(bin, 28 + body.length);
  return file;
}

test("GLB places its meshes, joins split points and keeps normals and names", () => {
  for (const uint8 of [false, true]) {
    const part = importModel(glb(undefined, { uint8 }));
    assertSolid(part, 2, 8);
    assert.deepEqual(analyseMesh(part).bounds, { min: [4, -0.5, -0.5], max: [6, 0.5, 0.5] });
    assert.equal(readAttribute(part.primitive.name, 0), "Part");
    assert.equal(readAttribute(part.primitive.material, 0), "Steel");
    for (let corner = 0; corner < part.vertexCount; corner += 1) near(Math.hypot(...readAttribute(part.vertex.N, corner)), 1);
  }
  const plain = importModel(glb());
  const mirrored = importModel(glb((json) => { json.nodes[1].scale = [-2, 1, 1]; }));
  assertSolid(mirrored, 2, 8);
  const outwards = (geometry) => Array.from({ length: geometry.vertexCount }, (_, corner) => {
    const place = getPosition(geometry, geometry.topology.vertexPoints[corner]);
    return readAttribute(geometry.vertex.N, corner).reduce((sum, value, axis) => sum + value * (place[axis] - [5, 0, 0][axis]), 0);
  }).every((side) => side > 0);
  assert.ok(outwards(plain) && outwards(mirrored));
  assertSolid(importModel(glb((json) => { json.nodes[1] = { mesh: 0, rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2] }; delete json.scenes; delete json.scene; })), 1, 8);
});

test("A GLB that is broken, points elsewhere or needs a decoder is refused", () => {
  for (const [change, message] of [
    [(json) => { json.buffers[0].uri = "http://example.com/a.bin"; }, /another file/],
    [(json) => { json.bufferViews[0].buffer = 1; }, /another file/],
    [(json) => { json.extensionsRequired = ["KHR_draco_mesh_compression"]; }, /KHR_draco_mesh_compression/],
    [(json) => { json.accessors[0].count = 1e6; json.accessors[1].count = 1e6; }, /past the end/],
    [(json) => { json.accessors[2].count = 1e12; }, /million triangles/],
    [(json) => { json.accessors[0].count = -1; }, /not a whole number/],
    [(json) => { json.accessors[0].byteOffset = 1e9; }, /past the end/],
    [(json) => { json.bufferViews[0].byteLength = 1e9; }, /past the end/],
    [(json) => { json.bufferViews[0].byteStride = 4; }, /stride/],
    [(json) => { json.accessors[2].bufferView = 0; }, /names point/],
    [(json) => { delete json.accessors[0].bufferView; }, /not a whole number/],
    [(json) => { json.nodes[1].children = [0]; }, /not a tree/],
    [(json) => { json.nodes[1].mesh = 7; }, /no meshes 7/],
    [(json) => { json.nodes[1].scale = [1, 1]; }, /3 numbers/],
    [(json) => { json.meshes[0].primitives[0].mode = 1; }, /no triangles/],
  ]) assert.throws(() => importModel(glb(change)), message);
  assert.throws(() => importModel(glb().subarray(0, 400)), /but is 400/);
  assert.throws(() => importModel(text('{"asset":{}}')), /as .glb/);
});
