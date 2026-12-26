import { decodeText } from "../../builtins/gen/platform.js";
import { geometryError } from "../attributes.js";
import { checkModelSize, type ModelMesh } from "./model.js";

type Json = Readonly<Record<string, unknown>>;

const MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;
/** Required extensions that leave the shape as this reads it. Any other is refused: it could change the shape. */
const HARMLESS = /^(KHR_mesh_quantization|KHR_texture_\w+|KHR_materials_\w+|KHR_lights_punctual|EXT_texture_\w+)$/;
const COMPONENTS: Readonly<Record<string, number>> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

const fail = (message: string): never => geometryError("model-glb", message);
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

export function isGlb(bytes: Uint8Array): boolean {
  return bytes.length >= 12 && viewOf(bytes).getUint32(0, true) === MAGIC;
}

/** A count or offset from the file: a whole number, zero or more. */
function whole(value: unknown, what: string, missing?: number): number {
  if (value === undefined && missing !== undefined) return missing;
  return Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : fail(`${what} is not a whole number`);
}

function numbers(value: unknown, missing: readonly number[], what: string): readonly number[] {
  if (value === undefined) return missing;
  return Array.isArray(value) && value.length === missing.length && value.every(Number.isFinite) ? (value as number[]) : fail(`${what} is not ${missing.length} numbers`);
}

function chunks(bytes: Uint8Array): { json: Json; bin: Uint8Array } {
  const view = viewOf(bytes);
  if (view.getUint32(4, true) !== 2) fail("Only version 2 of GLB is supported");
  const total = view.getUint32(8, true);
  if (total > bytes.length) fail(`The GLB file says it is ${total} bytes long but is ${bytes.length}`);
  let json: Json | undefined;
  let bin: Uint8Array | undefined;
  for (let at = 12; at + 8 <= total; ) {
    const length = view.getUint32(at, true);
    const type = view.getUint32(at + 4, true);
    const start = at + 8;
    if (length > total - start) fail("A chunk of the GLB file runs past its end");
    const chunk = bytes.subarray(start, start + length);
    if (type === JSON_CHUNK && !json) {
      let parsed: unknown;
      try { parsed = JSON.parse(decodeText(chunk)); } catch { fail("The GLB file's description is not valid JSON"); }
      json = isObject(parsed) ? parsed : fail("The GLB file's description is not an object");
    } else if (type === BIN_CHUNK) bin ??= chunk;
    at = start + length;
  }
  return { json: json ?? fail("The GLB file has no description"), bin: bin ?? new Uint8Array(0) };
}

/**
 * Every triangle of the default scene, each mesh placed by its nodes. Only the
 * file's own binary chunk is read: a buffer with a `uri` is refused, never
 * fetched. Skins and morph targets are not applied; points and lines are skipped.
 */
export function parseGlb(bytes: Uint8Array): ModelMesh {
  const { json, bin } = chunks(bytes);
  const data = viewOf(bin);
  const item = (list: string, index: unknown): Json => {
    const at = whole(index, `An index into ${list}`);
    const found = Array.isArray(json[list]) ? (json[list] as unknown[])[at] : undefined;
    return isObject(found) ? found : fail(`The GLB file has no ${list} ${at}`);
  };
  const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
  for (const name of list(json.extensionsRequired))
    if (typeof name !== "string" || !HARMLESS.test(name)) fail(`The GLB file needs ${String(name)}, which is not supported; export it without compression`);

  const read = (index: unknown, types: readonly string[]): { count: number; size: number; data: Float64Array } => {
    const accessor = item("accessors", index);
    const type = String(accessor.type);
    if (!types.includes(type)) fail(`Accessor ${String(index)} is ${type}, not ${types.join(" or ")}`);
    if (accessor.sparse !== undefined) fail("Sparse accessors are not supported");
    const size = COMPONENTS[type]!;
    const count = whole(accessor.count, "An accessor's count");
    const buffer = item("bufferViews", accessor.bufferView);
    if (whole(buffer.buffer, "A buffer view's buffer") !== 0 || item("buffers", 0).uri !== undefined)
      fail("The GLB file keeps its geometry in another file; export it with everything embedded");
    const [width, get, scale] = component(data, accessor.componentType);
    const start = whole(buffer.byteOffset, "A buffer view's offset", 0);
    const length = whole(buffer.byteLength, "A buffer view's length");
    const offset = whole(accessor.byteOffset, "An accessor's offset", 0);
    const stride = whole(buffer.byteStride, "A stride", 0) || width * size;
    if (stride < width * size) fail("A buffer view's stride is shorter than its elements");
    if (start + length > bin.length || (count > 0 && offset + stride * (count - 1) + width * size > length)) fail(`Accessor ${String(index)} reads past the end of its data`);
    const values = new Float64Array(count * size);
    for (let element = 0; element < count; element += 1)
      for (let part = 0; part < size; part += 1) {
        const value = get(start + offset + element * stride + part * width);
        values[element * size + part] = accessor.normalized === true ? Math.max(value / scale, -1) : value;
      }
    return { count, size, data: values };
  };

  const positions: number[] = [];
  const corners: number[] = [];
  const N: number[] = [];
  const uv: number[] = [];
  const Cd: number[] = [];
  const names: string[] = [];
  const materials: string[] = [];
  const has = { N: false, uv: false, Cd: false };

  const addPrimitive = (primitive: Json, matrix: readonly number[], name: string): void => {
    const mode = whole(primitive.mode, "A primitive's mode", 4);
    if (mode < 4) return;
    if (mode > 6) fail(`A primitive has the unknown mode ${mode}`);
    const attributes = isObject(primitive.attributes) ? primitive.attributes : fail("A primitive has no attributes");
    // Checked against what is already there before anything is read: many nodes can place one mesh.
    const size = whole(item("accessors", primitive.indices ?? attributes.POSITION).count, "An accessor's count");
    checkModelSize(corners.length + (mode === 4 ? size : size * 3));
    checkModelSize(positions.length / 3 + whole(item("accessors", attributes.POSITION).count, "An accessor's count"));
    const places = read(attributes.POSITION, ["VEC3"]);
    const optional = (key: string, types: readonly string[]) => {
      const found = attributes[key] === undefined ? undefined : read(attributes[key], types);
      if (found && found.count !== places.count) fail(`${key} has ${found.count} values for ${places.count} points`);
      return found;
    };
    const normal = optional("NORMAL", ["VEC3"]);
    const texture = optional("TEXCOORD_0", ["VEC2"]);
    const color = optional("COLOR_0", ["VEC3", "VEC4"]);
    const indices = primitive.indices === undefined ? undefined : read(primitive.indices, ["SCALAR"]).data;
    has.N ||= !!normal;
    has.uv ||= !!texture;
    has.Cd ||= !!color;
    const material = primitive.material === undefined ? "" : String(item("materials", primitive.material).name ?? "");

    const m = matrix;
    const first = positions.length / 3;
    for (let point = 0; point < places.count; point += 1) {
      const [x, y, z] = [places.data[point * 3]!, places.data[point * 3 + 1]!, places.data[point * 3 + 2]!];
      for (let axis = 0; axis < 3; axis += 1) positions.push(m[axis]! * x + m[axis + 4]! * y + m[axis + 8]! * z + m[axis + 12]!);
    }
    // Normals go through the cofactors, which also hold for uneven scales; a mirror turns both them and the winding.
    const cofactor = [0, 1, 2].map((column) => [0, 1, 2].map((row) => {
      const [a, b, c, d] = [(row + 1) % 3, (row + 2) % 3, (column + 1) % 3, (column + 2) % 3];
      return m[c * 4 + a]! * m[d * 4 + b]! - m[c * 4 + b]! * m[d * 4 + a]!;
    }));
    const mirrored = m[0]! * cofactor[0]![0]! + m[1]! * cofactor[0]![1]! + m[2]! * cofactor[0]![2]! < 0;
    const count = indices ? indices.length : places.count;
    const corner = (at: number): void => {
      const point = indices ? indices[at]! : at;
      if (!Number.isInteger(point) || point >= places.count) fail(`A triangle names point ${point} of ${places.count}`);
      corners.push(first + point);
      const n = normal ? [0, 1, 2].map((column) => normal.data[point * 3 + column]!) : [0, 0, 0];
      for (let row = 0; row < 3; row += 1) N.push((mirrored ? -1 : 1) * (cofactor[0]![row]! * n[0]! + cofactor[1]![row]! * n[1]! + cofactor[2]![row]! * n[2]!));
      uv.push(texture?.data[point * 2] ?? 0, texture?.data[point * 2 + 1] ?? 0);
      for (let part = 0; part < 4; part += 1) Cd.push(color && part < color.size ? color.data[point * color.size + part]! : 1);
    };
    const step = mode === 4 ? 3 : 1;
    for (let at = 0; at + 2 < count; at += step) {
      const triangle = mode === 6 ? [0, at + 1, at + 2] : mode === 5 && at % 2 ? [at + 1, at, at + 2] : [at, at + 1, at + 2];
      if (mirrored) triangle.reverse();
      triangle.forEach(corner);
      names.push(name);
      materials.push(material);
    }
  };

  const scenes = list(json.scenes);
  const roots = scenes.length ? list(item("scenes", json.scene ?? 0).nodes) : list(json.nodes).map((_, index) => index);
  const seen = new Set<unknown>();
  const waiting = roots.map((index) => ({ index, parent: IDENTITY as readonly number[] }));
  if (!scenes.length) {
    // Without a scene, start at the nodes that are nobody's child.
    const children = new Set(list(json.nodes).flatMap((node) => (isObject(node) ? list(node.children) : [])));
    waiting.splice(0, waiting.length, ...waiting.filter(({ index }) => !children.has(index)));
  }
  while (waiting.length) {
    const { index, parent } = waiting.pop()!;
    if (seen.has(index)) fail(`Node ${String(index)} is placed twice, so the scene is not a tree`);
    seen.add(index);
    const node = item("nodes", index);
    const matrix = multiply(parent, node.matrix === undefined ? placement(node) : numbers(node.matrix, IDENTITY, "A node's matrix"));
    if (node.mesh !== undefined) {
      const mesh = item("meshes", node.mesh);
      for (const primitive of list(mesh.primitives)) addPrimitive(isObject(primitive) ? primitive : fail("A mesh has a primitive that is not an object"), matrix, String(node.name ?? mesh.name ?? ""));
    }
    for (const child of list(node.children)) waiting.push({ index: child, parent: matrix });
  }
  if (!corners.length) fail("The GLB file has no triangles in its scene");
  return {
    positions,
    corners,
    offsets: Int32Array.from({ length: corners.length / 3 + 1 }, (_, face) => face * 3),
    vertex: { ...(has.N ? { N: { size: 3, data: N } } : {}), ...(has.uv ? { uv: { size: 2, data: uv } } : {}), ...(has.Cd ? { Cd: { size: 4, data: Cd } } : {}) },
    primitive: { ...(names.some(Boolean) ? { name: names } : {}), ...(materials.some(Boolean) ? { material: materials } : {}) },
  };
}

function component(view: DataView, type: unknown): [width: number, get: (at: number) => number, scale: number] {
  switch (type) {
    case 5120: return [1, (at) => view.getInt8(at), 127];
    case 5121: return [1, (at) => view.getUint8(at), 255];
    case 5122: return [2, (at) => view.getInt16(at, true), 32767];
    case 5123: return [2, (at) => view.getUint16(at, true), 65535];
    case 5125: return [4, (at) => view.getUint32(at, true), 4294967295];
    case 5126: return [4, (at) => view.getFloat32(at, true), 1];
    default: return fail(`An accessor has the unknown component type ${String(type)}`);
  }
}

/** Column-major, from a node's translation, rotation and scale. */
function placement(node: Json): number[] {
  const [tx, ty, tz] = numbers(node.translation, [0, 0, 0], "A node's translation") as [number, number, number];
  const [x, y, z, w] = numbers(node.rotation, [0, 0, 0, 1], "A node's rotation") as [number, number, number, number];
  const [sx, sy, sz] = numbers(node.scale, [1, 1, 1], "A node's scale") as [number, number, number];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

function multiply(a: readonly number[], b: readonly number[]): number[] {
  return Array.from({ length: 16 }, (_, at) => [0, 1, 2, 3].reduce((sum, part) => sum + a[part * 4 + (at % 4)]! * b[Math.floor(at / 4) * 4 + part]!, 0));
}
