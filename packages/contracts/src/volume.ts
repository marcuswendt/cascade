/**
 * Volumes: dense regular grids of samples, carried by a `volume` primitive.
 *
 * A volume primitive has no vertices, so its grid lives beside the topology in
 * `Geometry.volumes`: the k-th volume primitive owns `volumes[k]`.
 *
 * This module does not import `geometry.ts`, which imports it.
 */

/**
 * What the samples mean.
 *
 * `density` is unitless, 0 and up. How strongly it absorbs light is a render
 * setting, not part of the volume.
 *
 * `distance` is the signed distance to a surface in world units, negative
 * inside. Scaling the grid therefore means rewriting the samples.
 */
const VOLUME_CLASSES = ["density", "distance"] as const;
export type VolumeClass = (typeof VOLUME_CLASSES)[number];

export type VolumeVector = readonly [number, number, number];
export type VolumeAxes = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

/**
 * One scalar grid with cubic voxels.
 *
 * Sample `(i, j, k)` is `data[i + size[0] * (j + size[1] * k)]`: x runs
 * fastest, then y, then z. With the default axes y is up, so row 0 is the
 * BOTTOM row; a reader of a top-down file flips it. Its world position is
 * `origin + voxelSize * (i * X + j * Y + k * Z)`, where X, Y and Z are the
 * three rows of `axes`.
 */
export interface Volume {
  /** `density`, `heat` and so on. Two volumes may share a name, as after a merge. */
  readonly name: string;
  readonly class: VolumeClass;
  /** Sample counts along the grid's x, y and z. */
  readonly size: VolumeVector;
  /** World position of the CENTRE of the first sample, not of a box corner. */
  readonly origin: VolumeVector;
  /** World distance between neighbouring samples, the same on every axis. */
  readonly voxelSize: number;
  /**
   * Unit world directions of the grid's x, y and z, three numbers each. They
   * are orthogonal, because a shear would make distances wrong. They may be
   * left-handed, so a mirror needs no copy of the samples; whatever builds
   * faces from such a grid must flip their winding.
   */
  readonly axes: VolumeAxes;
  /**
   * Finite samples. Shared between geometries, never copied, and never written
   * after the volume is created: a checked array is not scanned again.
   */
  readonly data: Float32Array;
}

/** What `createVolume` takes; `axes` defaults to the world axes. */
export type VolumeParts = Omit<Volume, "axes"> & { readonly axes?: VolumeAxes };

/**
 * The document form, with plain arrays. `axes` is omitted when it is the
 * default. Meant for small grids: a full-size one belongs in a file.
 */
export interface VolumeJson {
  readonly name: string;
  readonly class: VolumeClass;
  readonly size: readonly number[];
  readonly origin: readonly number[];
  readonly voxelSize: number;
  readonly axes?: readonly number[];
  readonly data: readonly number[];
}

/** The most samples one volume may hold: 512 cubed, 512 MB as float32. */
export const MAX_VOLUME_SAMPLES = 512 ** 3;

const WORLD_AXES: VolumeAxes = Object.freeze([1, 0, 0, 0, 1, 0, 0, 0, 1] as const);
/** Wide enough for axes that have been through float32, narrow enough to refuse a scale. */
const AXIS_TOLERANCE = 1e-6;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED_NAMES = new Set(["__proto__", "prototype", "constructor"]);

/** Arrays already scanned, so that rebuilding a geometry does not rescan them. */
const finiteArrays = new WeakSet<Float32Array>();
const densityArrays = new WeakSet<Float32Array>();

function fail(code: string, message: string): never {
  throw new TypeError(`geometry/volume-${code}: ${message}`);
}

function finiteList(value: unknown, length: number): value is readonly number[] {
  return (
    Array.isArray(value) &&
    value.length === length &&
    Array.from(value).every((item) => Number.isFinite(item))
  );
}

/**
 * The voxel size, to three figures, at which the same bounds fit the limit.
 * Each axis is counted one sample over, so either way of counting a grid's
 * samples (cells or end points) fits.
 */
function fittingVoxelSize(size: readonly number[], voxelSize: number): number {
  const samples = size[0]! * size[1]! * size[2]!;
  let scale = Math.cbrt(samples / MAX_VOLUME_SAMPLES);
  for (;;) {
    const candidate = Number((voxelSize * scale).toPrecision(3));
    const ratio = candidate / voxelSize;
    const count = size.reduce((total, n) => total * (Math.ceil(n / ratio) + 1), 1);
    if (count <= MAX_VOLUME_SAMPLES) return candidate;
    scale *= 1.01;
  }
}

/**
 * The sample count of a grid, or a refusal when it is malformed or over the
 * limit. It allocates nothing: call it before building an array of samples.
 */
export function volumeSampleCount(size: readonly number[], voxelSize: number): number {
  if (!finiteList(size, 3) || size.some((n) => !Number.isSafeInteger(n) || n < 1))
    fail("size", "a volume's size is three whole numbers of at least 1");
  if (typeof voxelSize !== "number" || !Number.isFinite(voxelSize) || voxelSize <= 0)
    fail("voxel-size", "a volume's voxelSize must be a finite number above 0");
  const samples = size[0]! * size[1]! * size[2]!;
  if (samples > MAX_VOLUME_SAMPLES)
    fail(
      "too-large",
      `${size.join(" x ")} is ${samples} samples, over the limit of ${MAX_VOLUME_SAMPLES}; a voxel size of ${fittingVoxelSize(size, voxelSize)} would fit (asked for ${voxelSize})`,
    );
  return samples;
}

/** A zeroed sample array for a grid, refused before allocation when too large. */
export function volumeArray(size: readonly number[], voxelSize: number): Float32Array {
  return new Float32Array(volumeSampleCount(size, voxelSize));
}

function checkAxes(axes: unknown, name: string): void {
  if (!finiteList(axes, 9))
    fail("axes", `${name}.axes must be nine finite numbers`);
  for (let a = 0; a < 3; a += 1)
    for (let b = a; b < 3; b += 1) {
      let dot = 0;
      for (let c = 0; c < 3; c += 1) dot += axes[a * 3 + c]! * axes[b * 3 + c]!;
      if (Math.abs(dot - (a === b ? 1 : 0)) > AXIS_TOLERANCE)
        fail("axes", `${name}.axes must be unit length and at right angles to each other`);
    }
}

function checkSamples(data: Float32Array, volumeClass: VolumeClass, name: string): void {
  const density = volumeClass === "density";
  if ((density ? densityArrays : finiteArrays).has(data)) return;
  for (let index = 0; index < data.length; index += 1) {
    const value = data[index]!;
    if (!Number.isFinite(value))
      fail("non-finite", `${name} contains ${value} at sample ${index}`);
    if (density && value < 0)
      fail("negative-density", `${name} contains ${value} at sample ${index}; density is 0 and up`);
  }
  finiteArrays.add(data);
  if (density) densityArrays.add(data);
}

/**
 * Check and freeze one volume in place. `createGeometry` runs this on every
 * volume it is given. The sample array itself cannot be frozen.
 */
export function checkVolume(volume: Volume): void {
  if (typeof volume !== "object" || volume === null)
    fail("shape", "a volume must be an object");
  const { name, data } = volume;
  if (typeof name !== "string" || !NAME.test(name) || RESERVED_NAMES.has(name))
    fail("name", `${String(name)} is not a usable volume name`);
  if (!VOLUME_CLASSES.includes(volume.class))
    fail("class", `${name}.class must be one of ${VOLUME_CLASSES.join(", ")}`);
  const samples = volumeSampleCount(volume.size, volume.voxelSize);
  if (!finiteList(volume.origin, 3))
    fail("origin", `${name}.origin must be three finite numbers`);
  checkAxes(volume.axes, name);
  if (!(data instanceof Float32Array))
    fail("storage", `${name}.data must be a Float32Array`);
  if (data.length !== samples)
    fail("data-length", `${name}.data has ${data.length} samples and its size needs ${samples}`);
  checkSamples(data, volume.class, name);
  Object.freeze(volume.size);
  Object.freeze(volume.origin);
  Object.freeze(volume.axes);
  Object.freeze(volume);
}

/** Build a checked, frozen volume. `data` is shared with the caller, not copied. */
export function createVolume(parts: VolumeParts): Volume {
  const volume: Volume = { ...parts, axes: parts.axes ?? WORLD_AXES };
  checkVolume(volume);
  return volume;
}

export function volumeToJson(volume: Volume): VolumeJson {
  const { name, size, origin, voxelSize, axes } = volume;
  return {
    name,
    class: volume.class,
    size: [...size],
    origin: [...origin],
    voxelSize,
    ...(axes.some((value, index) => value !== WORLD_AXES[index]) ? { axes: [...axes] } : {}),
    data: Array.from(volume.data),
  };
}

/** The size and the data length are checked before the samples are allocated. */
export function volumeFromJson(value: VolumeJson): Volume {
  if (typeof value !== "object" || value === null)
    fail("shape", "a volume must be an object");
  const samples = volumeSampleCount(value.size, value.voxelSize);
  const raw = value.data;
  if (!Array.isArray(raw) || raw.length !== samples)
    fail("data-length", `a volume's data must be a list of ${samples} numbers`);
  const data = new Float32Array(samples);
  for (let index = 0; index < samples; index += 1) {
    const sample: unknown = raw[index];
    if (typeof sample !== "number")
      fail("data", `volume sample ${index} is not a number`);
    data[index] = sample;
  }
  if (!Array.isArray(value.origin)) fail("origin", "a volume's origin must be three finite numbers");
  if (value.axes !== undefined && !Array.isArray(value.axes))
    fail("axes", "a volume's axes must be nine finite numbers");
  return createVolume({
    name: value.name,
    class: value.class,
    size: [...value.size] as unknown as VolumeVector,
    origin: [...value.origin] as unknown as VolumeVector,
    voxelSize: value.voxelSize,
    ...(value.axes === undefined ? {} : { axes: [...value.axes] as unknown as VolumeAxes }),
    data,
  });
}
