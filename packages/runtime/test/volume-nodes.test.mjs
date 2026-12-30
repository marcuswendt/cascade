import assert from "node:assert/strict";
import test from "node:test";

import { boxGeometry } from "../dist/geometry/index.js";
import { UNGATED, cook, defaults, portsTaking, shortName, takers } from "./geometryNodes.mjs";
import { geometryOf, grid, names } from "./volumeFixtures.mjs";

/*
 * What every node that could be handed a volume does with one.
 *
 * IF THIS FAILS FOR A NEW NODE, decide what it does with a volume:
 * - It refuses (the gate does this by itself for a `geometry` or `scene` port): add it to
 *   REFUSES. Nothing else to do.
 * - It keeps volumes: add it to VOLUME_CARRIERS in
 *   src/builtins/kindRefusal.ts and to CARRIES here, with the input to feed
 *   and the output to look in. Keeping means every grid follows its primitive.
 * - It turns volumes into something else: add it to VOLUME_CARRIERS and to
 *   CONVERTS, with what it makes.
 * - It takes `any` value and is not about geometry: add it to UNGATED in
 *   geometryNodes.mjs.
 * Then decide the same for packed copies, in packed-nodes.test.mjs.
 */

/** Node name: the input to feed and the output that must still hold the volume. */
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
  "geo.LoopEnd": ["loop", "geometry"],
  "scene.Scene": ["inputs", "scene"],
  "geo.VolumeReshape": ["geometry", "geometry"],
  "geo.VolumeSmooth": ["geometry", "geometry"],
  "geo.VolumeCombine": ["a", "geometry"],
  "geo.ConvertVolume": ["geometry", "geometry"],
  "geo.Unpack": ["geometry", "geometry"],
};

/** Those of them that refuse a density volume; reshape-volume.test.mjs and combine-volumes.test.mjs check what they do. */
const DISTANCE_ONLY = ["geo.VolumeReshape", "geo.VolumeSmooth", "geo.VolumeCombine"];

/** Draws the rest and leaves volumes out; volume-render.test.mjs runs it. */
const SKIPS = ["geo.Render"];

/** Takes a volume and hands on something else. */
const CONVERTS = {
  // Closed solids of triangles. It needs the solid kernel, so tests/volume-nodes-studio.test.ts runs it.
  "geo.VolumeToMesh": "polygons",
};

// MeshToVolume is here because its input is a solid: a volume is what it makes.
const REFUSES = [
  "geo.CopyToPoints", "geo.SvgExport", "geo.Normal", "geo.MeshCheck", "geo.Boolean",
  "geo.AttributeTransfer", "geo.Resample", "geo.Fuse", "geo.Clean", "geo.FillHoles",
  "geo.Connectivity", "geo.Measure", "geo.PolyExtrude", "geo.Revolve", "geo.Mirror",
  "geo.Clip", "geo.Sweep", "geo.Subdivide", "geo.Scatter", "geo.Mountain", "geo.Bend",
  "geo.Twist", "geo.Taper", "geo.Ray", "geo.Reduce", "geo.Remesh", "geo.MeshToVolume",
  "geo.PointsToVolume",
  "pop.Simulate", "pop.Source", "pop.Solver", "pop.NoiseForce", "pop.Separate",
  "pop.FieldForce", "pop.Trail",
];

// Reads bounds only, to frame a picture.
const MEASURES = ["core.Camera"];
test("every node that could be handed a volume has been decided", () => {
  const decided = [...Object.keys(CARRIES), ...SKIPS, ...Object.keys(CONVERTS), ...REFUSES, ...UNGATED, ...MEASURES];
  const found = takers.map(shortName);
  assert.deepEqual(found.filter((name) => !decided.includes(name)), [], "new nodes: see the comment at the top of this test");
  assert.deepEqual(decided.filter((name) => !found.includes(name)), [], "names no node has any more");
  assert.equal(new Set(decided).size, decided.length, "a node is in two lists");
  for (const registration of takers.filter((item) => UNGATED.includes(shortName(item))))
    assert.deepEqual(portsTaking(registration, "geometry", "scene"), [], `${registration.moduleId} has a geometry input`);
});

test("every carrier keeps the volume", async () => {
  for (const [name, [input, output]] of Object.entries(CARRIES)) {
    const registration = takers.find((item) => shortName(item) === name);
    const volume = grid("a", DISTANCE_ONLY.includes(name) ? { class: "distance" } : {});
    for (const primitives of [[volume], [0, volume]]) {
      const geometry = geometryOf(primitives);
      const written = await cook(
        registration,
        { ...(name === "geo.VolumeCombine" ? { b: geometryOf([]) } : {}), [input]: input === "inputs" ? [geometry] : geometry },
        name === "geo.LoopEnd" ? { mode: "pieces" } : {},
      );
      const result = output === "scene" ? written.scene.geometry[0] : written[output];
      assert.deepEqual(names(result), ["a"], `${registration.moduleId} lost the volume`);
    }
  }
});

test("every other geometry input refuses a volume", async () => {
  for (const registration of takers.filter((item) => REFUSES.includes(shortName(item)))) {
    const execute = await registration.loadExecute("server");
    const ports = portsTaking(registration, "geometry");
    assert.ok(ports.length > 0, `${registration.moduleId} has no geometry input for the gate to check`);
    for (const port of ports)
      assert.throws(
        () => execute({ inputs: { [port]: geometryOf([grid("a")]) } }),
        (error) => error.message.includes(`${registration.moduleId} cannot work on a volume (input "${port}")`) &&
          error.message.includes("cascade.geo.VolumeToMesh"),
      );
  }
});

test("MeshToVolume follows its parameters", async () => {
  const { definition, loadExecute } = takers.find((item) => shortName(item) === "geo.MeshToVolume");
  const execute = await loadExecute("server");
  const geometry = boxGeometry({ size: [2, 1, 1] });
  const convert = (inputs = {}, props = {}) => {
    let result;
    execute({
      inputs: { ...defaults(definition.inputs), geometry, ...inputs },
      props: { ...defaults(definition.props), ...props },
      outputs: { geometry: { set: (value) => (result = value) } },
    });
    return result.volumes[0];
  };
  const plain = convert();
  assert.deepEqual([plain.name, plain.class, plain.voxelSize, plain.size], ["distance", "distance", 2 / 64, [70, 38, 38]]);
  const fog = convert({ divisions: 8, padding: 1 }, { output: "density" });
  assert.deepEqual([fog.name, fog.class, fog.size], ["density", "density", [10, 6, 6]]);
  const sized = convert({ divisions: 8, voxelSize: 0.5 }, { sizeBy: "voxelSize", name: "body" });
  assert.deepEqual([sized.name, sized.voxelSize], ["body", 0.5]);
  assert.throws(() => convert({ geometry: undefined }), /not connected/);
});
