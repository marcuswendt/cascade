import type { Camera } from "./camera.js";
import type { Color } from "./color.js";
import type { Light, Scene } from "./scene.js";
import type {
  Geometry,
  GeometryFileRef,
  GeometryJson,
  GeometrySerialized,
} from "./geometry.js";
import type { Vec2, Vec3, Vec4, Vec2i, Vec3i, Vec4i } from "./vectors.js";

export const CORE_TYPES = [
  "float",
  "int",
  "bool",
  "string",
  "vec2",
  "vec3",
  "vec4",
  "vec2i",
  "vec3i",
  "vec4i",
  "mat2",
  "mat3",
  "mat4",
  "image",
  "texture",
  "geometry",
  "points",
  "lines",
  "polyline",
  "rects",
  "color",
  "camera",
  "scene",
  "light",
  "asset",
  "array",
  "object",
  "bundle",
  "any",
] as const;

/** How many numbers a vector, matrix or colour value carries; the one table validation, the runtime and Studio share. */
export const TYPE_COMPONENTS: Readonly<Record<string, number>> = {
  vec2: 2,
  vec3: 3,
  vec4: 4,
  vec2i: 2,
  vec3i: 3,
  vec4i: 4,
  mat2: 4,
  mat3: 9,
  mat4: 16,
  color: 4,
};

/**
 * Types Cascade no longer offers, and the type that took their place. A saved
 * graph or a project node that still declares one loads, connects as it did and
 * passes its values through, with a `node/deprecated-type` warning.
 */
export const RETIRED_TYPES = { mesh: "geometry" } as const satisfies Readonly<
  Record<string, (typeof CORE_TYPES)[number]>
>;

export type CoreType = (typeof CORE_TYPES)[number];
/** @deprecated Declare the type `RETIRED_TYPES` names instead. */
export type RetiredType = keyof typeof RETIRED_TYPES;
export type NamespacedType = `${string}.${string}`;
export type CascadeType = CoreType | RetiredType | NamespacedType;

const TYPE_ALIASES: Readonly<Record<string, CoreType>> = {
  number: "float",
  boolean: "bool",
  curves: "polyline",
};

export const IMPLICIT_TYPE_CONVERSIONS: Readonly<Record<string, readonly string[]>> = {
  int: ["float", "string"],
  float: ["string"],
  bool: ["int", "float", "string"],
  vec2i: ["vec2"],
  vec3i: ["vec3"],
  vec4i: ["vec4"],
  /**
   * A geometry *is* a scene — one with the viewport's own camera and no lights.
   * So the wire is legal and nothing is lost, which is the widening rule this
   * table already follows. Every consumer of a `scene` input reads it through
   * `asScene`, which performs the promotion; see `scene.ts`.
   */
  geometry: ["scene"],
  vec4: ["color"],
  color: ["vec4"],
};

/** Canonicalize compatibility spellings before validation or connection checks. */
export function normalizeCascadeType(type: string | undefined): string {
  if (!type) return "any";
  return TYPE_ALIASES[type] ?? type;
}

export function isRetiredType(type: string): type is RetiredType {
  return Object.prototype.hasOwnProperty.call(RETIRED_TYPES, type);
}

/** The narrower types a `vec3` input may opt into with `alsoAccepts`. */
export const ALSO_ACCEPTED_TYPES = ["vec2", "float"] as const;
export type AlsoAcceptedType = (typeof ALSO_ACCEPTED_TYPES)[number];

/**
 * A value an `alsoAccepts` port took, as three numbers: a vec2 is x and y, a
 * float is z, and `missing` (the port's default) supplies the rest. The node
 * body receives the value as it was given and calls this when it wants three.
 */
export function widenToVec3(value: unknown, missing: readonly number[]): Vec3 {
  const given = typeof value === "number" ? [undefined, undefined, value] : Array.isArray(value) ? value : [];
  return [0, 1, 2].map((axis) => given[axis] ?? missing[axis] ?? 0) as unknown as Vec3;
}

/**
 * Shared widening rules for Studio, headless runtimes, and graph tooling.
 * `alsoAccepts` is the target port's own list of further types.
 */
export function canConnectTypes(source: string, target: string, alsoAccepts?: readonly string[]): boolean {
  const from = normalizeCascadeType(source);
  const to = normalizeCascadeType(target);
  return (
    (alsoAccepts?.some((type) => canConnectTypes(from, type)) ?? false) ||
    from === to ||
    from === "any" ||
    to === "any" ||
    (IMPLICIT_TYPE_CONVERSIONS[from]?.includes(to) ?? false)
  );
}
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue =
  JsonPrimitive | { readonly [key: string]: JsonValue } | readonly JsonValue[];
export type { Vec2, Vec3, Vec4, Vec2i, Vec3i, Vec4i } from "./vectors.js";
export type Mat2 = readonly [number, number, number, number];
export type Mat3 = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];
export type Mat4 = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

/**
 * The value on an `image` port: a path naming stored pixels, plus what they
 * are. The port carries the reference, never the pixels, so a value stays
 * small to snapshot, hash, trace and send to a Python stage.
 *
 * The path is always readable as a file by whoever needs a file. A host may
 * still hold the pixels in memory and write the file behind (see
 * {@link ImagePixels} and `AssetCapability.keepImage`): a reader in the same
 * process gets the pixels without a decode, and the host makes the file whole
 * before anything reads it from disk (a final copy, a Python stage, the end of
 * a run).
 */
export interface ImageRef {
  readonly path: string;
  readonly size: Vec2i;
  readonly channels: "r" | "a" | "rg" | "rgb" | "rgba";
  readonly depth: "u8" | "u16" | "f16" | "f32";
  readonly space: "srgb" | "linear";
}

/**
 * An image's pixels in memory: 8-bit RGBA, sRGB, unpremultiplied, row-major
 * with the top row first. This is the layout of `ImageData` and of a PNG's
 * decoded rows, so handing pixels on in memory and handing them on through a
 * PNG give the next node the same numbers.
 */
export interface ImagePixels {
  readonly width: number;
  readonly height: number;
  /** `width * height * 4` bytes. Owned by the host once kept: never mutate. */
  readonly data: Uint8ClampedArray;
}

declare const textureHandleBrand: unique symbol;
/**
 * The value on a `texture` wire: a real GPU texture on the graph's one device,
 * owned by the graph on its maker's behalf. Made with `outputTexture`; passed
 * on as it is, never copied, destroyed or written to a file.
 */
export interface TextureHandle {
  readonly [textureHandleBrand]: true;
  readonly texture: GPUTexture;
  readonly width: number;
  readonly height: number;
  readonly layers: number;
  readonly format: GPUTextureFormat;
}
/** What `outputTexture` makes. */
export interface TextureSpec {
  readonly width: number;
  readonly height: number;
  /** Array layers, 1 unless told otherwise. */
  readonly layers?: number;
  /** `rgba16float` unless told otherwise. */
  readonly format?: GPUTextureFormat;
  /** `GPUTextureUsage` flags, RENDER_ATTACHMENT unless told otherwise. TEXTURE_BINDING and COPY_SRC are always added. */
  readonly usage?: number;
  readonly mipLevelCount?: number;
}
export type Point =
  readonly [number, number] | readonly [number, number, number];
export interface PointSet {
  readonly points: readonly Point[];
}
export type LineSegment = readonly [Point, Point];
export interface LineSegments {
  readonly segments: readonly LineSegment[];
}
export interface Polyline {
  readonly points: readonly Point[];
  readonly closed?: boolean;
  readonly weight?: number;
}
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly tag?: string;
}
export interface Rects {
  readonly rects: readonly Rect[];
}
export interface AssetRef {
  readonly path: string;
  readonly mediaType?: string;
}
export type SerializableValue =
  JsonValue | AssetRef | ImageRef | GeometryJson | GeometryFileRef;

export type ValueForType<T extends CascadeType> = T extends "float" | "int"
  ? number
  : T extends "bool"
    ? boolean
    : T extends "string"
      ? string
      : T extends "vec2"
        ? Vec2
        : T extends "vec3"
          ? Vec3
          : T extends "vec4"
            ? Vec4
            : T extends "vec2i"
              ? Vec2i
              : T extends "vec3i"
                ? Vec3i
                : T extends "vec4i"
                  ? Vec4i
                  : T extends "mat2"
                    ? Mat2
                    : T extends "mat3"
                      ? Mat3
                      : T extends "mat4"
                        ? Mat4
                        : T extends "color"
                          ? Color
                          : T extends "camera"
                            ? Camera
                          : T extends "scene"
                            ? Scene
                          : T extends "light"
                            ? Light
                          : T extends "image"
                            ? ImageRef
                            : T extends "texture"
                              ? TextureHandle
                              : T extends "geometry"
                                ? Geometry
                                : T extends "points"
                                  ? PointSet
                                  : T extends "lines"
                                    ? LineSegments
                                    : T extends "polyline"
                                      ? Polyline
                                      : T extends "rects"
                                        ? Rects
                                        : T extends "asset"
                                          ? AssetRef
                                          : T extends "array"
                                            ? readonly unknown[]
                                            : T extends "object" | "bundle"
                                              ? Readonly<
                                                  Record<string, unknown>
                                                >
                                              : unknown;

export type SerializableValueForType<T extends CascadeType> =
  T extends "texture"
    ? never
    : T extends "geometry"
      ? GeometrySerialized
      : T extends "array"
        ? readonly JsonValue[]
        : T extends "object" | "bundle"
          ? Readonly<Record<string, JsonValue>>
          : T extends "any" | RetiredType | NamespacedType
            ? JsonValue
            : ValueForType<T>;
