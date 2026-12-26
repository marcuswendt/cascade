import { geometryError } from "../attributes.js";
import { checkModelSize, type ModelMesh } from "./model.js";
import { eachLine } from "./text.js";

export function looksLikeObj(start: string): boolean {
  return /^\s*(v|vn|vt|f|o|g|mtllib|usemtl)\s/m.test(start) || /^\s*#/.test(start);
}

/**
 * Faces with their normals, texture places, colours, object or group name and
 * material name. Polygons stay whole. Lines, curves and the .mtl file are not read.
 */
export function parseObj(text: string): ModelMesh {
  const positions: number[] = [];
  const colors: number[] = [];
  const textures: number[] = [];
  const normals: number[] = [];
  const corners: number[] = [];
  const offsets: number[] = [0];
  const N: number[] = [];
  const uv: number[] = [];
  const Cd: number[] = [];
  const names: string[] = [];
  const materials: string[] = [];
  let hasNormals = false;
  let hasTextures = false;
  let hasColors = false;
  let name = "";
  let material = "";
  let held = "";

  eachLine(text, (raw, number) => {
    if (raw.endsWith("\\")) {
      held += `${raw.slice(0, -1)} `;
      return;
    }
    const line = held + raw;
    held = "";
    const [word, ...rest] = line.split(/\s+/);
    const wrong = (what: string): never => geometryError("model-obj", `Line ${number} of the OBJ file ${what}: ${line.slice(0, 80)}`);
    const numbers = (least: number): number[] => {
      const values = rest.map(Number);
      return values.length >= least && values.every(Number.isFinite) ? values : wrong(`needs ${least} numbers`);
    };
    switch (word) {
      case "v": {
        const values = numbers(3);
        positions.push(values[0]!, values[1]!, values[2]!);
        // Not in the format, but common: a colour after the position.
        if (values.length >= 6) hasColors = true;
        for (let part = 3; part < 6; part += 1) colors.push(values.length >= 6 ? values[part]! : 1);
        break;
      }
      case "vt": {
        const values = numbers(1);
        textures.push(values[0]!, values[1] ?? 0);
        break;
      }
      case "vn":
        normals.push(...numbers(3).slice(0, 3));
        break;
      case "f": {
        const face = rest.includes("#") ? rest.slice(0, rest.indexOf("#")) : rest;
        if (face.length < 3) wrong("has a face with fewer than three corners");
        for (const corner of face) {
          const [v, vt, vn] = corner.split("/");
          // Numbers start at 1; negative ones count back from the last so far.
          const index = (value: string | undefined, count: number): number => {
            const at = Number(value);
            const found = at < 0 ? count + at : at - 1;
            return Number.isInteger(at) && found >= 0 && found < count ? found : wrong(`names ${value || "nothing"}, but there are ${count} so far`);
          };
          const point = index(v, positions.length / 3);
          const texture = vt ? index(vt, textures.length / 2) : -1;
          const normal = vn ? index(vn, normals.length / 3) : -1;
          corners.push(point);
          Cd.push(colors[point * 3]!, colors[point * 3 + 1]!, colors[point * 3 + 2]!, 1);
          uv.push(textures[texture * 2] ?? 0, textures[texture * 2 + 1] ?? 0);
          N.push(normals[normal * 3] ?? 0, normals[normal * 3 + 1] ?? 0, normals[normal * 3 + 2] ?? 0);
          hasTextures ||= texture >= 0;
          hasNormals ||= normal >= 0;
        }
        checkModelSize(corners.length);
        offsets.push(corners.length);
        names.push(name);
        materials.push(material);
        break;
      }
      case "o":
      case "g":
        name = rest.join(" ");
        break;
      case "usemtl":
        material = rest.join(" ");
        break;
    }
  });
  if (positions.length && offsets.length === 1) geometryError("model-obj", "The OBJ file has points but no faces");
  return {
    positions,
    corners,
    offsets,
    vertex: {
      ...(hasNormals ? { N: { size: 3, data: N } } : {}),
      ...(hasTextures ? { uv: { size: 2, data: uv } } : {}),
      ...(hasColors ? { Cd: { size: 4, data: Cd } } : {}),
    },
    primitive: { ...(names.some(Boolean) ? { name: names } : {}), ...(materials.some(Boolean) ? { material: materials } : {}) },
  };
}
