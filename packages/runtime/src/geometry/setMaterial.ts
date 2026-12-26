import { isStringAttribute, type Geometry } from "@cascade/contracts";

import { attributeDefault, geometryError, setAttribute } from "./attributes.js";
import { matchGroupPattern } from "./groupPattern.js";
import { DEFAULT_FILL } from "./shade.js";

export interface MaterialOptions {
  /** A pattern of primitives; the ones outside it keep what they had. */
  readonly group?: string;
  /** Red, green, blue and alpha. Left out, `Cd` is not touched. */
  readonly color?: ArrayLike<number>;
  readonly rough: number;
  readonly metallic: number;
  /** The light given off: red, green and blue. */
  readonly glow: ArrayLike<number>;
}

/** Writes what a face is made of onto the primitives, by the names `gpu/materials.ts` reads. */
export function setMaterial(geometry: Geometry, { group = "", color, rough, metallic, glow }: MaterialOptions): Geometry {
  // Matched once, before anything is written: a pattern may read @rough or @Cd.
  const mask = group.trim() === "" ? undefined : matchGroupPattern(geometry, "primitive", group);
  const written: [name: string, values: number[]][] = [
    ["rough", [rough]],
    ["metallic", [metallic]],
    ["Ce", Array.from(glow).slice(0, 3)],
  ];
  if (color) written.push(["Cd", Array.from(color).slice(0, 4)]);
  return written.reduce((result, [name, values]) => write(result, name, values, mask), geometry);
}

function write(geometry: Geometry, name: string, values: readonly number[], mask: Uint8Array | undefined): Geometry {
  if (!values.every(Number.isFinite)) geometryError("attribute-value", `primitive.${name} needs finite numbers, not ${values.join(", ")}`);
  const size = values.length;
  const before = mask && geometry.primitive[name];
  if (before && (isStringAttribute(before) || before.size !== size))
    geometryError("attribute-size", `primitive.${name} is not ${size} number${size === 1 ? "" : "s"} per element, so part of it cannot be set; clear the group`);
  const data = new Float32Array(geometry.primitiveCount * size);
  for (let primitive = 0; primitive < geometry.primitiveCount; primitive += 1)
    for (let i = 0; i < size; i += 1) {
      const at = primitive * size + i;
      if (!mask || mask[primitive]) data[at] = values[i]!;
      else if (before) data[at] = before.data[at]!;
      // A face with no colour is drawn in this one; 0 would make it see-through.
      else data[at] = name === "Cd" ? DEFAULT_FILL[i]! : attributeDefault(name);
    }
  return setAttribute(geometry, "primitive", name, { storage: "f32", size, data });
}
