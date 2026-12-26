import type { Geometry } from "@cascade/contracts";

import { decodeText } from "../../builtins/gen/platform.js";
import { geometryError } from "../attributes.js";
import { isGlb, parseGlb } from "./glb.js";
import { modelGeometry, type ModelMesh, type ModelOptions } from "./model.js";
import { looksLikeObj, parseObj } from "./obj.js";
import { isBinaryStl, parseAsciiStl, parseBinaryStl } from "./stl.js";

export type { ModelOptions } from "./model.js";

/** V8 cannot hold a longer string. */
const MAX_TEXT_BYTES = 500_000_000;

/**
 * Read a model file as solid geometry. The bytes decide the format, not the
 * name, and nothing in them is trusted: every count and offset is checked
 * against the file's length before it is used.
 */
export function importModel(bytes: Uint8Array, options: ModelOptions = {}): Geometry {
  return modelGeometry(parse(bytes), options);
}

function parse(bytes: Uint8Array): ModelMesh {
  if (isGlb(bytes)) return parseGlb(bytes);
  if (isBinaryStl(bytes)) return parseBinaryStl(bytes);
  const start = decodeText(bytes.subarray(0, 4096));
  if (/^\s*solid\b/i.test(start) && !start.includes("\0")) return parseAsciiStl(decode(bytes));
  // Binary STL with bytes missing or left over.
  if (start.includes("\0")) return parseBinaryStl(bytes);
  if (looksLikeObj(start)) return parseObj(decode(bytes));
  geometryError("model-format", /^\s*\{/.test(start) ? "A .gltf file keeps its geometry in other files; export the model as .glb" : "The file is not an STL, OBJ or GLB model");
}

function decode(bytes: Uint8Array): string {
  if (bytes.length > MAX_TEXT_BYTES) geometryError("model-size", "The text model is over 500 MB; save it as binary STL or GLB");
  return decodeText(bytes);
}
