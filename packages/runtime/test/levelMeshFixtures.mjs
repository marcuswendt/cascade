/** A geometry holding one made-up grid, and the check that a mesh is a sound solid. */
import assert from "node:assert/strict";
import { createVolume } from "@cascade/contracts";
import { analyseMesh, boxGeometry, meshToVolume, volumeToMesh } from "../dist/geometry/index.js";

export const holding = (size, value, parts = {}) => {
  const data = new Float32Array(size[0] * size[1] * size[2]);
  for (let at = 0; at < data.length; at += 1)
    data[at] = value(at % size[0], Math.floor(at / size[0]) % size[1], Math.floor(at / size[0] / size[1]));
  const volume = createVolume({ name: "grid", class: "distance", size, origin: [0, 0, 0], voxelSize: 1, data, ...parts });
  const source = meshToVolume(boxGeometry({ size: [1, 1, 1] }), { divisions: 1 });
  return { ...source, volumes: [volume] };
};

export function check(mesh, label) {
  const analysis = analyseMesh(mesh);
  assert.deepEqual(analysis.problems.map(({ message }) => message), [], label);
  assert.ok(analysis.solid && analysis.winding === "outward", label);
  return analysis;
}

// Manifold's level set ran out of memory at 120, 128, 160 and 200. The sides lie between samples, tight in the grid.
export function checkBox(divisions) {
  const middle = (divisions + 3) / 2, half = divisions / 2;
  const row = Float64Array.from({ length: divisions + 4 }, (_, i) => Math.abs(i - middle) - half);
  const mesh = volumeToMesh(holding([row.length, row.length, row.length], (i, j, k) => Math.max(row[i], row[j], row[k])));
  const { volume, bounds, parts } = check(mesh, `${divisions}`);
  assert.equal(parts.length, 1);
  assert.ok(volume / divisions ** 3 > 0.9998 && volume / divisions ** 3 < 1 + 1e-9, `${divisions}: ${volume}`);
  assert.deepEqual([bounds.min, bounds.max], [[1.5, 1.5, 1.5], [divisions + 1.5, divisions + 1.5, divisions + 1.5]]);
}
