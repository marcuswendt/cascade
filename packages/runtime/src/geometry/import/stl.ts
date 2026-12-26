import { geometryError } from "../attributes.js";
import { checkModelSize, type ModelMesh } from "./model.js";
import { eachLine } from "./text.js";

const HEADER = 84;
const TRIANGLE = 50;

/**
 * Binary STL says how many triangles follow its header, so its length gives it
 * away. The word `solid` does not: many binary files start with it too.
 */
export function isBinaryStl(bytes: Uint8Array): boolean {
  return bytes.length >= HEADER && bytes.length === HEADER + TRIANGLE * triangleCount(bytes);
}

function triangleCount(bytes: Uint8Array): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true);
}

/**
 * Three points of its own per triangle; the shared ones are found by welding.
 * The stored normals are ignored: they repeat the winding or are wrong.
 */
export function parseBinaryStl(bytes: Uint8Array): ModelMesh {
  if (bytes.length < HEADER) geometryError("model-stl", "The STL file is shorter than its header");
  const count = triangleCount(bytes);
  if (HEADER + TRIANGLE * count > bytes.length)
    geometryError("model-stl", `The STL file says it has ${count} triangles but only holds ${Math.floor((bytes.length - HEADER) / TRIANGLE)}`);
  checkModelSize(count * 3);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const positions = new Float64Array(count * 9);
  for (let triangle = 0; triangle < count; triangle += 1)
    for (let value = 0; value < 9; value += 1)
      positions[triangle * 9 + value] = view.getFloat32(HEADER + triangle * TRIANGLE + 12 + value * 4, true);
  return { positions, corners: Int32Array.from({ length: count * 3 }, (_, corner) => corner), offsets: Int32Array.from({ length: count + 1 }, (_, face) => face * 3) };
}

export function parseAsciiStl(text: string): ModelMesh {
  const positions: number[] = [];
  const offsets: number[] = [0];
  let inside = false;
  eachLine(text, (line, number) => {
    const [word, ...rest] = line.split(/\s+/);
    switch (word!.toLowerCase()) {
      case "outer":
        if (inside) geometryError("model-stl", `Line ${number} of the STL file starts a facet inside another`);
        inside = true;
        break;
      case "vertex": {
        const place = rest.slice(0, 3).map(Number);
        if (!inside || place.length < 3 || !place.every(Number.isFinite)) geometryError("model-stl", `Line ${number} of the STL file is not a vertex: ${line.slice(0, 80)}`);
        positions.push(...place);
        break;
      }
      case "endloop": {
        const corners = positions.length / 3;
        if (!inside || corners - offsets[offsets.length - 1]! < 3) geometryError("model-stl", `Line ${number} of the STL file ends a facet with fewer than three vertices`);
        checkModelSize(corners);
        offsets.push(corners);
        inside = false;
        break;
      }
    }
  });
  if (inside) geometryError("model-stl", "The STL file stops in the middle of a facet");
  return { positions, corners: Int32Array.from({ length: positions.length / 3 }, (_, corner) => corner), offsets };
}
