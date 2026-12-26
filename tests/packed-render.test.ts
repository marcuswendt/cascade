import { createCanvas } from '@napi-rs/canvas';
import { CAMERA_DEFAULTS, createGeometry, PRIMITIVE_KINDS, type Camera, type Geometry, type Scene } from '@cascade/contracts';
import { describe, expect, it } from 'vitest';

import { geometryBounds } from '../packages/runtime/src/geometry/primitives.js';
import { renderScene, type RenderOptions } from '../packages/runtime/src/geometry/render.js';
import { packedLayer, solidShader } from '../packages/runtime/src/geometry/shade.js';
import { unpack } from '../packages/runtime/src/geometry/unpack.js';

/*
 * Packed copies are drawn pixel for pixel as the same geometry unpacked.
 */

type Kind = 'poly' | 'line' | 'packed';
interface Part {
  readonly points: readonly number[];
  readonly kind: Kind;
  readonly Cd?: readonly number[];
  readonly width?: number;
}

function build(
  places: readonly (readonly number[])[],
  parts: readonly Part[],
  { width = 3, storage = Float64Array, copies }: {
    width?: number;
    storage?: Float32ArrayConstructor | Float64ArrayConstructor;
    copies?: Geometry['packed'];
  } = {},
): Geometry {
  const offsets = [0];
  const vertexPoints: number[] = [];
  for (const part of parts) offsets.push(vertexPoints.push(...part.points));
  const name = storage === Float32Array ? 'f32' : 'f64';
  const primitive: Record<string, never> = {};
  for (const [attribute, size] of [['Cd', 4], ['width', 1]] as const)
    if (parts.some((part) => part[attribute] !== undefined))
      Object.assign(primitive, {
        [attribute]: {
          storage: 'f64',
          size,
          data: Float64Array.from(parts.flatMap((part) => [part[attribute] ?? new Array(size).fill(0)].flat())),
        },
      });
  return createGeometry({
    pointCount: places.length,
    point: { P: { storage: name, size: width, data: storage.from(places.flatMap((place) => place.slice(0, width))) } as never },
    primitive,
    topology: {
      vertexPoints: Int32Array.from(vertexPoints),
      offsets: Int32Array.from(offsets),
      kinds: Uint8Array.from(parts, (part) => PRIMITIVE_KINDS.indexOf(part.kind === 'line' ? 'poly' : part.kind)),
      closed: Uint8Array.from(parts, (part) => (part.kind === 'poly' ? 1 : 0)),
    },
    packed: copies,
  });
}

const octahedron = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1.3]];
const EIGHT = [[0, 2, 4], [2, 1, 4], [1, 3, 4], [3, 0, 4], [2, 0, 5], [1, 2, 5], [3, 1, 5], [0, 3, 5]];

/** Solid with its own colours on some faces and none of its own widths. */
const coloured = build(
  octahedron,
  EIGHT.map((points, index) => ({ points, kind: 'poly', Cd: [index / 8, 0.9 - index / 10, 0.4, index === 3 ? 0.5 : 1] })),
  { storage: Float32Array },
);
/** Solid taking the copy's colour. */
const plain = build(octahedron, EIGHT.map((points) => ({ points, kind: 'poly' })), { storage: Float32Array });
/** Two lines, with widths and colours, a lone face and two bare points. */
const wires = build(
  [[-1, -1, 0], [1, -1, 0.4], [1, 1, -0.2], [-1, 1, 0.7], [0, 0, 1], [0.3, 0.2, 0], [0.9, 0.1, 0.1], [0.4, 0.9, 0.2], [1.4, 1.4, 0]],
  [
    { points: [0, 1, 2, 3], kind: 'line', Cd: [1, 0.8, 0, 1], width: 3 },
    { points: [3, 4, 1], kind: 'line', Cd: [0, 0.8, 1, 0.8], width: 1.5 },
    { points: [5, 6, 7], kind: 'poly', Cd: [1, 0, 1, 1], width: 2 },
  ],
);
/** Two-wide: two faces sharing an edge, a line and a bare point. */
const card = build(
  [[-1, -1], [0, -1.2], [1, -1], [1, 1], [0, 0.8], [-1, 1], [0, 1.6]],
  [
    { points: [0, 1, 4, 5], kind: 'poly' },
    { points: [1, 2, 3, 4], kind: 'poly' },
    { points: [0, 3], kind: 'line' },
  ],
  { width: 2 },
);
const dust = build([[0, 0, 0], [0.5, 0.5, 0.5], [-0.5, 0.2, -0.4]], []);

function random(seed: number): () => number {
  return () => {
    seed = (Math.imul(seed, 48271) >>> 0) % 2147483647;
    return seed / 2147483647;
  };
}

/** Turned, unevenly scaled, sometimes mirrored or sheared; columns are where x, y and z go. */
function matrix(next: () => number, size: number): number[] {
  const [a, b, c] = [next() * 6.3, next() * 6.3, next() * 6.3];
  const scale = [0.3 + next(), 0.3 + next() * 2, 0.3 + next()].map((value) => value * size);
  if (next() < 0.3) scale[0] *= -1;
  const turn = (v: number[]) => {
    let [x, y, z] = v as [number, number, number];
    [y, z] = [y * Math.cos(a) - z * Math.sin(a), y * Math.sin(a) + z * Math.cos(a)];
    [x, z] = [x * Math.cos(b) + z * Math.sin(b), -x * Math.sin(b) + z * Math.cos(b)];
    [x, y] = [x * Math.cos(c) - y * Math.sin(c), x * Math.sin(c) + y * Math.cos(c)];
    return [x, y, z];
  };
  const shear = next() < 0.2 ? next() : 0;
  return [...turn([scale[0]!, 0, 0]), ...turn([shear, scale[1]!, 0]), ...turn([0, 0, scale[2]!])];
}

interface Field {
  readonly shapes: readonly Geometry[];
  /** Whether the packed primitives carry their own colour and width. */
  readonly own?: boolean;
  readonly ordinary?: boolean;
  readonly width?: number;
  readonly count?: number;
  readonly seed?: number;
  /** Places the last copies across and beyond the camera plane. */
  readonly near?: boolean;
}

/** Copies spread well past the frame, in among ordinary faces, lines and points. */
function field({ shapes, own = true, ordinary = true, width = 3, count = 40, seed = 7, near = false }: Field): Geometry {
  const next = random(seed);
  const places: number[][] = [];
  const parts: Part[] = [];
  const shape: number[] = [];
  const transforms: number[] = [];
  const add = (...points: number[][]) => points.map((point) => places.push(point) - 1);
  const style = (): Pick<Part, 'Cd' | 'width'> =>
    own ? { Cd: [next(), next(), next(), 0.4 + next() * 0.6], width: 0.5 + next() * 4 } : {};
  const behind = () => {
    // A sheet behind most copies and one cutting through them.
    for (const z of [-4, 0.1]) {
      const [a, b, c, d, e, f] = add([-5, -3, z], [0, -3, z - 1], [5, -3, z], [5, 2, z + 1], [0, 2, z], [-5, 2, z - 0.5]);
      parts.push({ points: [a!, b!, e!, f!], kind: 'poly', ...style() }, { points: [b!, c!, d!, e!], kind: 'poly', ...style() });
    }
    parts.push({ points: add([-6, -6, -6], [6, 5, 2], [6, -5, -2]), kind: 'line', ...style() });
    add([1, 1, 2], [-2, 1, -5]);
  };
  for (let index = 0; index < count; index += 1) {
    if (ordinary && index === count >> 1) behind();
    const spread = index % 5 === 0 ? 20 : 6;
    const close = near && index >= count - 6;
    const place = close
      ? [(next() - 0.5) * 3, (next() - 0.5) * 3, 8 + (next() - 0.5) * 4]
      : [(next() - 0.5) * spread, (next() - 0.5) * spread, (next() - 0.5) * 4];
    const [point] = add(place);
    // Every seventh copy stands where the one before does, or on a corner of an ordinary face.
    parts.push({ points: [index % 7 === 6 ? (ordinary && index > count >> 1 ? 0 : point! - 1) : point!], kind: 'packed', ...style() });
    shape.push(Math.floor(next() * shapes.length));
    transforms.push(...matrix(next, close ? 1.5 : 0.6));
  }
  return build(places, parts, {
    width,
    copies: { shapes, shape: Int32Array.from(shape), transforms: Float64Array.from(transforms) },
  });
}

const camera: Camera = { ...CAMERA_DEFAULTS, translate: [0.4, 0.3, 9], rotate: [-3, 4, 0], resolution: [400, 300] };

function pixels(scene: readonly Geometry[], over: Partial<RenderOptions>) {
  const canvas = renderScene(scene, {
    camera,
    size: [400, 300],
    background: [0.1, 0.1, 0.2, 0.5],
    stroke: [1, 0.2, 0.2, 1],
    strokeWidth: 1.5,
    opacity: 0.9,
    pointRadius: 2.5,
    drawPoints: true,
    surface: (w, h) => createCanvas(w, h) as never,
    shade: solidShader(),
    copies: packedLayer,
    ...over,
  }) as never as ReturnType<typeof createCanvas>;
  return Buffer.from(canvas.getContext('2d').getImageData(0, 0, 400, 300).data);
}

/** How many pixels of the two pictures differ. */
function differing(one: Buffer, other: Buffer): number {
  let count = 0;
  for (let at = 0; at < one.length; at += 4) if (one.readUInt32LE(at) !== other.readUInt32LE(at)) count += 1;
  return count;
}

const CASES: Record<string, Geometry[]> = {
  'solid shapes, own and carried colour': [field({ shapes: [coloured, plain] })],
  'lines, faces and bare points in a shape, with widths': [field({ shapes: [wires, plain] })],
  'every shape together': [field({ shapes: [coloured, plain, wires, card, dust], count: 80, seed: 11 })],
  'nothing carried by the copies': [field({ shapes: [coloured, plain, wires], own: false, seed: 3 })],
  'copies alone': [field({ shapes: [plain, dust], ordinary: false, own: false, seed: 5 })],
  'flat shapes on flat points': [field({ shapes: [card], width: 2, seed: 13 })],
  'a flat shape on points in space': [field({ shapes: [card, dust], seed: 17 })],
  'across the camera plane': [field({ shapes: [coloured, wires, dust], near: true, seed: 19 })],
  'two geometries in one scene': [field({ shapes: [plain], count: 12 }), field({ shapes: [wires, coloured], count: 12, seed: 23 })],
};

describe('packed copies in the renderer', () => {
  for (const projection of ['perspective', 'orthographic'] as const) {
    const view = { camera: { ...camera, projection, orthowidth: 11 } };

    it.each(Object.entries(CASES))(`draws %s as unpacked, ${projection}`, (_, scene) => {
      const expanded = scene.map(unpack);
      const want = pixels(expanded, view);
      expect(differing(pixels(scene, view), want)).toBe(0);
      // Not an empty match: much of the frame is drawn on.
      expect(differing(want, pixels([], view))).toBeGreaterThan(2000);
    });
  }

  it('draws a copy as a dot when it is not asked to draw copies', () => {
    const scene = [field({ shapes: [plain], ordinary: false })];
    expect(differing(pixels(scene, { copies: undefined }), pixels(scene.map(unpack), {}))).toBeGreaterThan(1000);
  });

  it('fits a camera to the copies as to what they unpack to', () => {
    const one = build([[10, 0, 0]], [{ points: [0], kind: 'packed' }], {
      copies: { shapes: [plain], shape: Int32Array.of(0), transforms: Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1) },
    });
    expect(geometryBounds(one)).toEqual(geometryBounds(unpack(one)));
    // The point goes, so copies of a shape with nothing in it leave nothing.
    const empty = createGeometry({ ...one, packed: { ...one.packed!, shapes: [build([], [])] } });
    expect(geometryBounds(empty)).toBeUndefined();
  });

  it('draws more points than a Set holds', () => {
    const count = 2 ** 24 + 8;
    const many = createGeometry({
      pointCount: count,
      point: { P: { storage: 'f32', size: 3, data: new Float32Array(count * 3) } },
      topology: {
        vertexPoints: Int32Array.from({ length: count }, (_, index) => index),
        offsets: Int32Array.of(0, count),
        kinds: Uint8Array.of(PRIMITIVE_KINDS.indexOf('poly')),
        closed: Uint8Array.of(0),
      },
    });
    const calls: string[] = [];
    const context = new Proxy({}, { get: (target: Record<string, unknown>, name: string) => target[name] ?? (() => calls.push(name)) });
    renderScene([many], {
      camera, size: [4, 4], stroke: [1, 1, 1, 1], strokeWidth: 1, opacity: 1, pointRadius: 1, drawPoints: true,
      surface: () => ({ width: 4, height: 4, getContext: () => context }) as never,
    });
    expect(calls.filter((name) => name === 'arc')).toHaveLength(0);
  }, 120_000);
});
