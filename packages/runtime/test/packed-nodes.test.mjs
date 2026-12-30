import assert from "node:assert/strict";
import test from "node:test";

import { createGeometry } from "@cascade/contracts";

import { UNGATED, cook, portsTaking, shortName, takers } from "./geometryNodes.mjs";
import { MIRROR, SKEW, copy, expanded, flat, packedGeometry, solid, wedge } from "./packedFixtures.mjs";

/*
 * What every node that could be handed packed copies does with them.
 *
 * IF THIS FAILS FOR A NEW NODE, decide what it does with a packed copy:
 * - It refuses (the gate does this by itself for a `geometry` or `scene` port):
 *   add it to REFUSES. Nothing else to do.
 * - It keeps them: add it to the packed carriers in src/builtins/kindRefusal.ts
 *   and to CARRIES here. Keeping means that every copy still has its shape and
 *   its 3x3, and that a node which moves points turns the 3x3s with them.
 * - It keeps them on one input only: name that input in both places.
 * - It turns them into something else: add it to the packed carriers and to
 *   CONVERTS here.
 */

/** Node name: the input to feed, the output to look in, and what else it needs to run. */
const CARRIES = {
  "geo.Transform": ["geometry", "geometry"],
  "geo.Merge": ["inputs", "geometry"],
  "geo.Delete": ["geometry", "geometry"],
  "geo.Group": ["geometry", "geometry"],
  "geo.Attribute": ["geometry", "geometry"],
  "geo.Material": ["geometry", "geometry"],
  "geo.AttributePromote": ["geometry", "geometry"],
  "geo.ForEach": ["geometry", "geometry"],
  "geo.Piece": ["geometry", "geometry"],
  "geo.Loop": ["geometry", "loop"],
  "geo.LoopPiece": ["loop", "geometry"],
  "geo.LoopEnd": ["loop", "geometry", {}, { mode: "pieces" }],
  "geo.CopyToPoints": ["source", "geometry", { target: points([[0, 0, 0]]) }],
  "scene.Scene": ["inputs", "scene"],
};

/** Carriers that still refuse packed copies on these inputs. */
/** Draws them: tests/packed-render.test.ts holds the pictures to those of Unpack. */
const DRAWS = ["geo.Render"];

const REFUSES_ON = { "geo.CopyToPoints": ["target"] };

/** Takes packed copies and hands on ordinary geometry, every corner where the copy had it. */
const CONVERTS = { "geo.Unpack": ["geometry", "geometry"] };

const REFUSES = [
  "geo.SvgExport", "geo.Normal", "geo.MeshCheck", "geo.Boolean",
  "geo.AttributeTransfer", "geo.Resample", "geo.Fuse", "geo.Clean", "geo.FillHoles",
  "geo.Connectivity", "geo.Measure", "geo.PolyExtrude", "geo.Revolve", "geo.Mirror",
  "geo.Clip", "geo.Sweep", "geo.Subdivide", "geo.Scatter", "geo.Mountain", "geo.Bend",
  "geo.Twist", "geo.Taper", "geo.Ray", "geo.Reduce", "geo.Remesh", "geo.MeshToVolume",
  "geo.PointsToVolume", "geo.VolumeToMesh", "geo.VolumeReshape", "geo.VolumeSmooth",
  "geo.VolumeCombine", "geo.ConvertVolume",
  "pop.Simulate", "pop.Source", "pop.Solver", "pop.NoiseForce", "pop.Separate",
  "pop.FieldForce", "pop.Trail",
];

/** Bare points, `width` numbers each. */
function points(places, width = 3, attributes = {}) {
  return createGeometry({
    pointCount: places.length,
    point: { P: { storage: "f64", size: width, data: Float64Array.from(places.flat()) }, ...attributes },
    topology: { vertexPoints: new Int32Array(0), offsets: Int32Array.of(0), kinds: new Uint8Array(0), closed: new Uint8Array(0) },
  });
}

const node = (name) => takers.find((item) => shortName(item) === name);
const close = (actual, wanted) => {
  const [a, b] = [actual, wanted].map((value) => value.flat(2));
  assert.equal(a.length, b.length);
  a.forEach((value, index) => assert.ok(Math.abs(value - b[index]) < 1e-9, `${index}: ${value}, not ${b[index]}`));
};

// Reads bounds only, to frame a picture.
const MEASURES = ["core.Camera"];
test("every node that could be handed packed copies has been decided", () => {
  const decided = [...Object.keys(CARRIES), ...Object.keys(CONVERTS), ...DRAWS, ...REFUSES, ...UNGATED, ...MEASURES];
  const found = takers.map(shortName);
  assert.deepEqual(found.filter((name) => !decided.includes(name)), [], "new nodes: see the comment at the top of this test");
  assert.deepEqual(decided.filter((name) => !found.includes(name)), [], "names no node has any more");
  assert.equal(new Set(decided).size, decided.length, "a node is in two lists");
});

test("every carrier keeps each copy's place, shape and 3x3", async () => {
  for (const [name, [input, output, inputs, props]] of Object.entries(CARRIES))
    for (const items of [
      [copy(solid, [1, 2, 3], SKEW)],
      [0, copy(solid, [10, 0, 0], SKEW), copy(wedge, [20, 0, 1]), copy(solid, [0, 7, 1], MIRROR)],
    ]) {
      const geometry = packedGeometry(items);
      const written = await cook(node(name), { ...inputs, [input]: input === "inputs" ? [geometry] : geometry }, props);
      const result = output === "scene" ? written.scene.geometry[0] : written[output];
      assert.deepEqual(expanded(result), expanded(geometry), `${name} moved or lost a copy`);
      assert.equal(result.packed.shapes.length, geometry.packed.shapes.length, `${name} repeated a shape`);
      result.packed.shapes.forEach((shape, index) => assert.equal(shape, geometry.packed.shapes[index], `${name} copied a shape`));
    }
});

test("every converter hands on ordinary geometry in the same places", async () => {
  const geometry = packedGeometry([0, copy(solid, [10, 0, 0], SKEW), copy(wedge, [20, 0, 1])]);
  for (const [name, [input, output]] of Object.entries(CONVERTS)) {
    const result = (await cook(node(name), { [input]: geometry }))[output];
    assert.equal(result.packed, undefined, `${name} left packed copies`);
    close(expanded(result), expanded(geometry));
  }
});

test("every other geometry and scene input refuses packed copies", async () => {
  const packed = packedGeometry([0, copy(solid)]);
  const refusing = [...REFUSES.map((name) => [name, portsTaking(node(name), "geometry", "scene")]), ...Object.entries(REFUSES_ON)];
  for (const [name, ports] of refusing) {
    assert.ok(ports.length > 0, `${name} has no geometry input for the gate to check`);
    for (const port of ports)
      for (const value of [packed])
        await assert.rejects(
          cook(node(name), { [port]: value }),
          { message: `cascade.${name} cannot work on packed copies (input "${port}"). Turn them into ordinary geometry with cascade.geo.Unpack first.` },
        );
  }
});

test("Copy to Points places packed copies in space, on 2D points too", async () => {
  // A quarter turn about z and a doubling, then the place: worked by hand.
  const target = points([[5, 0, 4], [0, 6, -2]], 3, {
    orient: { storage: "f64", size: 4, data: Float64Array.of(0, 0, Math.SQRT1_2, Math.SQRT1_2, 0, 0, 0, 1) },
    pscale: { storage: "f64", size: 1, data: Float64Array.of(2, 1) },
  });
  const placed = [([x, y, z]) => [5 - 2 * y, 2 * x, 4 + 2 * z], ([x, y, z]) => [x, 6 + y, z - 2]];
  for (const width of [2, 3]) {
    const source = packedGeometry([copy(solid, [1, 2, 0], SKEW), copy(wedge, [3, 0, 0])], {}, width);
    const { geometry } = await cook(node("geo.CopyToPoints"), { source, target });
    close(expanded(geometry), placed.flatMap((place) => expanded(source).map((corners) => corners.map(place))));
    assert.deepEqual(geometry.packed.shapes, [solid, wedge]);
    assert.ok(geometry.packed.shapes.every((shape) => shape.packed === undefined), "copies of copies");
    assert.equal(geometry.point.P.size, 3);
  }
});

test("Copy to Points keeps flat packed copies flat", async () => {
  const source = packedGeometry([copy(flat, [1, 2])], {}, 2);
  const { geometry } = await cook(node("geo.CopyToPoints"), { source, target: points([[5, 1, 4]]) });
  assert.equal(geometry.point.P.size, 2);
  close(expanded(geometry), expanded(source).map((corners) => corners.map(([x, y]) => [x + 5, y + 1, 0])));
});
