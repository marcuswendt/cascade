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
