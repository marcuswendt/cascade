import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_VOLUME_SAMPLES,
  PRIMITIVE_KINDS,
  createGeometry,
  createVolume,
  geometryFromJson,
  geometryToJson,
  isGeometryJson,
  volumeArray,
  volumeFromJson,
  volumeSampleCount,
  volumeToJson,
} from "../dist/index.js";

const POLY = PRIMITIVE_KINDS.indexOf("poly");
const VOLUME = PRIMITIVE_KINDS.indexOf("volume");

function grid(overrides = {}) {
  return {
    name: "density",
    class: "density",
    size: [3, 2, 2],
    origin: [-1, 0.5, 2],
    voxelSize: 0.25,
    data: Float32Array.from({ length: 12 }, (_, index) => index / 7),
    ...overrides,
  };
}

/** One geometry per list of kinds; a poly takes the three points. */
function geometry(kinds, volumes, topology = {}) {
  const offsets = [0];
  const vertexPoints = [];
  for (const kind of kinds) {
    if (kind === POLY) vertexPoints.push(0, 1, 2);
    offsets.push(vertexPoints.length);
  }
  return createGeometry({
    pointCount: 3,
    point: { P: { storage: "f32", size: 3, data: new Float32Array(9) } },
    topology: {
      vertexPoints: Int32Array.from(vertexPoints),
      offsets: Int32Array.from(offsets),
      kinds: Uint8Array.from(kinds),
      closed: Uint8Array.from(kinds, (kind) => (kind === POLY ? 1 : 0)),
      ...topology,
    },
    ...(volumes === undefined ? {} : { volumes }),
  });
}

const throughText = (value) => JSON.parse(JSON.stringify(value));

test("volume is appended, so saved kind indices keep their meaning", () => {
  assert.deepEqual([...PRIMITIVE_KINDS], ["poly", "bezier", "mesh", "packed", "volume"]);
});

test("a volume survives a round trip through JSON text", () => {
  const turned = createVolume(
    grid({
      name: "sdf",
      class: "distance",
      axes: [0, 1, 0, -1, 0, 0, 0, 0, 1],
      data: Float32Array.from({ length: 12 }, (_, index) => index / 7 - 1),
    }),
  );
  assert.deepEqual(volumeFromJson(throughText(volumeToJson(turned))), turned);

  const plain = createVolume(grid());
  assert.deepEqual(plain.axes, [1, 0, 0, 0, 1, 0, 0, 0, 1]);
  assert.equal("axes" in volumeToJson(plain), false);
  assert.deepEqual(volumeFromJson(throughText(volumeToJson(plain))), plain);
});

test("polys and several named volumes with different grids share one geometry", () => {
  const density = createVolume(grid());
  const heat = createVolume(
    grid({ name: "heat", size: [1, 1, 2], voxelSize: 2, data: Float32Array.of(4, 5) }),
  );
  const mixed = geometry([VOLUME, POLY, VOLUME], [density, heat]);
  assert.equal(mixed.primitiveCount, 3);
  assert.equal(mixed.vertexCount, 3);
  assert.deepEqual(mixed.volumes.map((volume) => volume.name), ["density", "heat"]);
  const json = throughText(geometryToJson(mixed));
  assert.equal(isGeometryJson(json), true);
  assert.deepEqual(geometryFromJson(json), mixed);
});

test("createGeometry shares the sample array and freezes the volume around it", () => {
  const volume = grid({ axes: [1, 0, 0, 0, 1, 0, 0, 0, 1] });
  const { data } = volume;
  const first = geometry([VOLUME], [volume]);
  assert.equal(first.volumes[0].data, data);
  assert.equal(createVolume(grid({ data })).data, data);
  assert.equal(geometry([VOLUME], first.volumes).volumes[0], first.volumes[0]);
  assert.equal(Object.isFrozen(first.volumes), true);
  assert.equal(Object.isFrozen(first.volumes[0]), true);
  assert.equal(Object.isFrozen(first.volumes[0].origin), true);
});

test("the volumes and the volume primitives must match", () => {
  const volume = createVolume(grid());
  assert.throws(() => geometry([VOLUME], undefined), /geometry\/volume-count/);
  assert.throws(() => geometry([VOLUME, VOLUME], [volume]), /geometry\/volume-count/);
  assert.throws(() => geometry([POLY], [volume]), /geometry\/volume-count/);
  assert.throws(
    () => geometry([VOLUME], [volume], { closed: Uint8Array.of(1) }),
    /geometry\/volume-closed/,
  );
  assert.throws(
    () =>
      geometry([VOLUME], [volume], {
        vertexPoints: Int32Array.of(0),
        offsets: Int32Array.of(0, 1),
      }),
    /geometry\/volume-vertices/,
  );
});

test("axes must be orthogonal unit vectors, of either hand", () => {
  createVolume(grid({ axes: [-1, 0, 0, 0, 1, 0, 0, 0, 1] }));
  const h = Math.fround(Math.SQRT1_2);
  createVolume(grid({ axes: [h, h, 0, -h, h, 0, 0, 0, 1] }));
  for (const axes of [
    [2, 0, 0, 0, 1, 0, 0, 0, 1],
    [1, 0, 0, h, h, 0, 0, 0, 1],
    [0, 0, 0, 0, 1, 0, 0, 0, 1],
    [NaN, 0, 0, 0, 1, 0, 0, 0, 1],
    [1, 0, 0],
  ])
    assert.throws(() => createVolume(grid({ axes })), /geometry\/volume-axes/);
});

test("malformed grids and samples are refused", () => {
  const refuse = (overrides, code) =>
    assert.throws(() => createVolume(grid(overrides)), new RegExp(`geometry/volume-${code}:`));
  refuse({ data: new Float32Array(11) }, "data-length");
  refuse({ data: new Float64Array(12) }, "storage");
  refuse({ data: new Float32Array(12).fill(NaN) }, "non-finite");
  refuse({ data: new Float32Array(12).fill(Infinity) }, "non-finite");
  refuse({ data: new Float32Array(12).fill(-1) }, "negative-density");
  refuse({ size: [3, 4] }, "size");
  refuse({ size: [0, 2, 2] }, "size");
  refuse({ size: [1.5, 2, 4] }, "size");
  refuse({ voxelSize: 0 }, "voxel-size");
  refuse({ origin: [0, 0, Infinity] }, "origin");
  refuse({ class: "colour" }, "class");
  refuse({ name: "__proto__" }, "name");
  const json = volumeToJson(createVolume(grid()));
  assert.throws(() => volumeFromJson({ ...json, data: [1] }), /volume-data-length/);
  assert.throws(() => volumeFromJson({ ...json, data: json.data.map(String) }), /volume-data:/);
  assert.throws(() => volumeFromJson({ ...json, data: json.data.map(() => 1e39) }), /volume-non-finite/);
});

test("samples passed as a distance are still checked as a density", () => {
  const data = new Float32Array(12).fill(-1);
  createVolume(grid({ class: "distance", data }));
  assert.throws(() => createVolume(grid({ data })), /volume-negative-density/);
});

test("a grid over the limit is refused before allocating, with a size that fits", () => {
  assert.equal(volumeSampleCount([576, 465, 288], 1), 77_137_920);
  const json = { ...grid(), data: [] };
  const real = globalThis.Float32Array;
  let allocated = 0;
  globalThis.Float32Array = new Proxy(real, {
    construct(target, args) {
      allocated += 1;
      return Reflect.construct(target, args);
    },
  });
  try {
    volumeArray([2, 2, 2], 1);
    assert.equal(allocated, 1, "the probe sees an allocation");
    for (const [size, voxelSize] of [
      [[4000, 3000, 2000], 0.01],
      [[1_000_000_000, 1, 1], 0.5],
    ]) {
      for (const attempt of [
        () => volumeArray(size, voxelSize),
        () => volumeFromJson({ ...json, size, voxelSize }),
      ])
        assert.throws(attempt, (error) => {
          assert.match(error.message, /geometry\/volume-too-large/);
          assert.ok(error.message.includes(size.join(" x ")));
          const fit = Number(/voxel size of (\S+) would fit/.exec(error.message)[1]);
          const samples = size.reduce(
            (total, n) => total * (Math.ceil(((n - 1) * voxelSize) / fit) + 1),
            1,
          );
          assert.ok(fit > voxelSize);
          assert.ok(samples <= MAX_VOLUME_SAMPLES, `${samples} samples at ${fit}`);
          return true;
        });
    }
    assert.equal(allocated, 1);
  } finally {
    globalThis.Float32Array = real;
  }
});

test("geometry without volumes serialises exactly as before", () => {
  const text =
    '{"kind":"geometry","pointCount":2,"point":{"P":{"storage":"f64","size":2,"data":[0,1,2,3]}},' +
    '"topology":{"vertexPoints":[0,1],"offsets":[0,2]},"primitiveGroups":{"edge":[0]}}';
  const old = geometryFromJson(JSON.parse(text));
  assert.equal(JSON.stringify(geometryToJson(old)), text);
  assert.equal("volumes" in old, false);
  assert.equal("volumes" in geometry([POLY], []), false);
});
