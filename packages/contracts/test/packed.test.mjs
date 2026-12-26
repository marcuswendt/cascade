import assert from "node:assert/strict";
import test from "node:test";

import {
  PRIMITIVE_KINDS,
  createGeometry,
  createVolume,
  geometryFromJson,
  geometryToJson,
  isGeometryJson,
} from "../dist/index.js";

const PACKED = PRIMITIVE_KINDS.indexOf("packed");
const TURN = [0, 1, 0, -1, 0, 0, 0, 0, 1];
const SQUASH = [1 / 3, 0, 0, 0.1, 2, 0, 0, 0, 0];

const cloud = (...P) => createGeometry({
  pointCount: P.length / 3,
  point: { P: { storage: "f64", size: 3, data: Float64Array.from(P) } },
});

/** Three copies of two shapes, standing at x = 0, 1 and 2. */
function parts(overrides = {}, topology = {}) {
  return {
    pointCount: 3,
    point: { P: { storage: "f64", size: 3, data: Float64Array.of(0, 0, 0, 1, 0, 0, 2, 0, 0) } },
    topology: {
      vertexPoints: Int32Array.of(0, 1, 2),
      offsets: Int32Array.of(0, 1, 2, 3),
      kinds: new Uint8Array(3).fill(PACKED),
      closed: new Uint8Array(3),
      ...topology,
    },
    packed: {
      shapes: [cloud(0, 0, 0), cloud(1, 1, 1, 2, 2, 2)],
      shape: Int32Array.of(1, 0, 1),
      transforms: Float64Array.from([...TURN, ...SQUASH, ...TURN]),
      ...overrides,
    },
  };
}

test("the packed kind keeps its saved number", () => {
  assert.equal(PACKED, 3);
});

test("packed copies are kept by reference and frozen", () => {
  const given = parts();
  const geometry = createGeometry(given);
  assert.equal(geometry.packed.shapes[1], given.packed.shapes[1]);
  assert.equal(geometry.packed.transforms, given.packed.transforms);
  assert.ok(Object.isFrozen(geometry.packed) && Object.isFrozen(geometry.packed.shapes));
});

test("packed copies survive JSON without loss, each shape written once", () => {
  const geometry = createGeometry(parts());
  const json = JSON.parse(JSON.stringify(geometryToJson(geometry)));
  assert.equal(json.packed.shapes.length, 2);
  assert.ok(isGeometryJson(json));
  assert.deepEqual(geometryFromJson(json), geometry);
});

test("geometry without packed copies has no packed entry", () => {
  assert.equal("packed" in cloud(0, 0, 0), false);
  assert.equal("packed" in geometryToJson(cloud(0, 0, 0)), false);
});

test("bad packed copies are refused", () => {
  const nested = createGeometry(parts());
  const volume = createGeometry({
    pointCount: 0,
    point: { P: { storage: "f64", size: 3, data: new Float64Array(0) } },
    topology: {
      vertexPoints: new Int32Array(0), offsets: Int32Array.of(0, 0),
      kinds: Uint8Array.of(PRIMITIVE_KINDS.indexOf("volume")), closed: new Uint8Array(1),
    },
    volumes: [createVolume({ name: "a", class: "density", size: [1, 1, 1], origin: [0, 0, 0], voxelSize: 1, data: new Float32Array(1) })],
  });
  const shape = cloud(0, 0, 0);
  const broken = { ...shape, pointCount: 2 };
  const same = Int32Array.of(0, 0, 0);
  for (const [code, overrides, topology] of [
    ["packed-count", { shape: Int32Array.of(0, 1) }],
    ["packed-transforms", { transforms: new Float64Array(9) }],
    ["packed-shape-index", { shape: Int32Array.of(0, 1, 2) }],
    ["packed-shapes", { shapes: [shape, shape] }],
    ["packed-nested", { shapes: [nested], shape: same }],
    ["packed-volume", { shapes: [volume], shape: same }],
    ["attribute-length", { shapes: [broken], shape: same }],
    ["packed-non-finite", { transforms: new Float64Array(27).fill(NaN) }],
    ["packed-storage", { transforms: new Float32Array(27) }],
    ["packed-closed", {}, { closed: Uint8Array.of(0, 1, 0) }],
    ["packed-vertices", {}, { offsets: Int32Array.of(0, 2, 2, 3) }],
  ])
    assert.throws(() => createGeometry(parts(overrides, topology)), new RegExp(`geometry/${code}:`), code);
  assert.throws(() => createGeometry({ ...parts(), packed: undefined }), /geometry\/packed-count:/);
});

test("bad packed JSON is refused", () => {
  const json = geometryToJson(createGeometry(parts()));
  for (const packed of [
    null, {}, { ...json.packed, shape: [0.5, 0, 1] }, { ...json.packed, transforms: ["1"] },
    { ...json.packed, shapes: [json, json.packed.shapes[0]] }, { ...json.packed, shapes: [null, null] },
  ])
    assert.equal(isGeometryJson({ ...json, packed }), false);
});
