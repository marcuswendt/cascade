/**
 * Existing 2D geometry graphs keep giving identical output.
 *
 * `fixtures/geo-2d-reference.json` was recorded from the code as it stood
 * before any solid mesh node existed: complete geometry tables, the SVG text,
 * and hashes of the raster (raw pixels, and the PNG bytes the node wrote).
 * Never re-record it to make a failure go away; a difference here means a
 * saved 2D graph now draws something else. If only `png` differs and `sha256`
 * matches, the canvas package's PNG encoder changed, not the picture.
 *
 * Recording (`CASCADE_RECORD_GEO_REFERENCE=1`) refuses to replace a fixture.
 *
 * 2026-12-30: the raster hashes, and only those, were recorded again when @napi-rs/canvas went from 1.0.8 to
 * 1.2.1 (Marcus picked the new version). Measured with the same code on both: at most 2 levels of 255 differ.
 * `CASCADE_RECORD_GEO_PIXELS=1` does that, and refuses while a geometry table or SVG differs. For a new
 * version of the canvas package only, after measuring it the same way.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { createCanvas, loadImage } from '@napi-rs/canvas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CAMERA_DEFAULTS, type Camera, type Geometry } from '@cascade/contracts';

import {
  circleRegistration,
  copyToPointsRegistration,
  mergeRegistration,
  rectangleRegistration,
  renderRegistration,
  svgExportRegistration,
  transformRegistration,
} from '../packages/runtime/src/builtins/geo/index.js';
import { GeometryBuilder } from '../packages/runtime/src/geometry/builder.js';
import { setGroup } from '../packages/runtime/src/geometry/groups.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/geo-2d-reference.json', import.meta.url));
const RECORD = process.env.CASCADE_RECORD_GEO_REFERENCE === '1';

type Values = Record<string, any>;

/** Cook one registered node with its declared defaults. */
async function cook(registration: any, inputs: Values = {}, props: Values = {}) {
  const { definition } = registration;
  const values: Values = {};
  const outputs: Values = {};
  for (const name of Object.keys(definition.outputs))
    outputs[name] = { set: (value: unknown) => { values[name] = value; } };
  const inputValues: Values = {};
  for (const [name, input] of Object.entries<any>(definition.inputs)) {
    if (input.variadic) inputValues[name] = [];
    else if ('default' in input) inputValues[name] = input.default;
  }
  const propValues: Values = {};
  for (const [name, prop] of Object.entries<any>(definition.props ?? {}))
    propValues[name] = prop.default;
  let bytes = new Uint8Array(0);
  const execute = await registration.loadExecute('server');
  await execute({
    nodeId: 'reference',
    inputs: { ...inputValues, ...inputs },
    outputs,
    props: { ...propValues, ...props },
    capabilities: {
      assets: {
        write: async (data: Uint8Array | string, metadata: any) => {
          if (typeof data !== 'string') bytes = data as Uint8Array<ArrayBuffer>;
          return { path: `/assets/${metadata.suggestedName}`, mediaType: metadata.mediaType };
        },
        read: async () => new Uint8Array(0),
      },
    },
    signal: { aborted: false, addEventListener() {}, removeEventListener() {} },
    progress: { report() {} },
  });
  return { values, bytes };
}

const geo = async (registration: any, inputs?: Values, props?: Values): Promise<Geometry> =>
  (await cook(registration, inputs, props)).values.geometry;

/** Typed arrays become plain arrays tagged with their class; keys are sorted. */
function plain(value: any): any {
  if (ArrayBuffer.isView(value))
    return { [value.constructor.name]: Array.from(value as unknown as ArrayLike<number>) };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, plain(value[key])]));
  return value;
}

const TOP: Camera = { ...CAMERA_DEFAULTS, translate: [0, 0, 12], resolution: [240, 180] };
const OBLIQUE: Camera = { ...TOP, translate: [6, 4, 9], rotate: [-20, 32, 0] };

async function raster(scene: Geometry, camera: Camera, props: Values = {}) {
  const { bytes } = await cook(renderRegistration, { scene, camera }, { size: [240, 180], ...props });
  const image = await loadImage(Buffer.from(bytes));
  const context = createCanvas(image.width, image.height).getContext('2d');
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, image.width, image.height);
  let ink = 0;
  for (let index = 3; index < data.length; index += 4) if (data[index] !== 0) ink += 1;
  return {
    size: [image.width, image.height],
    ink,
    sha256: createHash('sha256').update(data).digest('hex'),
    png: createHash('sha256').update(bytes).digest('hex'),
  };
}

/** Copy targets carrying what CopyToPoints reads and transfers. */
function targets(normalSize: 2 | 3): Geometry {
  const builder = new GeometryBuilder({ positionSize: 2 });
  for (let index = 0; index < 5; index += 1) builder.addPoint(index * 1.5 - 3, (index % 2) - 0.5);
  const normals: number[] = [];
  for (let index = 0; index < 5; index += 1) {
    normals.push(Math.cos(index), Math.sin(index));
    if (normalSize === 3) normals.push(0);
  }
  builder.setNumericAttribute('point', 'pscale', new Float32Array([0.5, 1, 0.75, 0.25, 1.25]), 1, 'f32');
  builder.setNumericAttribute('point', 'N', new Float32Array(normals), normalSize, 'f32');
  builder.setNumericAttribute('point', 'id', new Int32Array([9, 8, 7, 6, 5]), 1, 'i32');
  return setGroup(builder.build(), 'point', 'some', [1, 3]);
}

/** Closed and open polygons with every per-primitive style, plus a loose point. */
function styled(): Geometry {
  const builder = new GeometryBuilder({ positionSize: 2 });
  const points = [[-3, -2], [0, -2], [0, 1], [-3, 1], [1, -1], [3, 2], [2, -2]] as const;
  const at = points.map(([x, y]) => builder.addPoint(x, y));
  builder.addPrimitive(at.slice(0, 4), { closed: true, kind: 'poly' });
  builder.addPrimitive(at.slice(4, 6), { closed: false, kind: 'poly' });
  builder.setNumericAttribute('primitive', 'Cd', new Float32Array([1, 0.2, 0, 1, 0, 0.4, 1, 0.5]), 4, 'f32');
  builder.setNumericAttribute('primitive', 'width', new Float32Array([5, 2]), 1, 'f32');
  return builder.build();
}

async function record() {
  const rectangle = await geo(rectangleRegistration, { size: [2, 1], center: [0.5, -0.25] });
  const bezier = await geo(circleRegistration, { radius: [1, 0.6] });
  const polygon = await geo(circleRegistration, { divisions: 7 }, { type: 'poly' });
  const transformed = await geo(transformRegistration, {
    geometry: bezier, translate: [1, 2], rotate: 33, scale: [1.5, -0.5], pivot: [0.2, 0.1],
  });
  const merged = await geo(mergeRegistration, { inputs: [rectangle, polygon, styled()] });
  const copied = await geo(copyToPointsRegistration, { source: rectangle, target: targets(2) });
  const copied3 = await geo(copyToPointsRegistration, { source: rectangle, target: targets(3) });
  const plainCopies = await geo(
    copyToPointsRegistration, { source: polygon, target: targets(2) }, { useTargetOrientations: false },
  );
  const grouped = await geo(
    copyToPointsRegistration, { source: bezier, target: targets(2) }, { targetGroup: 'some' },
  );
  const geometry = {
    rectangle, bezier, polygon, transformed, merged, copied, copied3, plainCopies, grouped,
  };

  const svg: Values = {};
  for (const [name, value] of Object.entries(geometry))
    svg[name] = (await cook(svgExportRegistration, { geometry: value })).values.svg;
  svg.filled = (await cook(
    svgExportRegistration, { geometry: merged }, { fillMode: 'solid', fill: [0.2, 0.4, 0.6, 1] },
  )).values.svg;

  const pixels: Values = {};
  for (const [name, value] of Object.entries(geometry)) pixels[name] = await raster(value, TOP);
  pixels.oblique = await raster(copied, OBLIQUE, { strokeWidth: 3 });
  pixels.styled = await raster(styled(), TOP, {
    background: [1, 1, 1, 1], opacity: 0.6, drawPoints: true, pointRadius: 4,
  });
  return JSON.parse(JSON.stringify({ geometry: plain(geometry), svg, pixels }));
}

describe('2D geometry output is unchanged since before solid meshes', () => {
  const previous = (globalThis as any).OffscreenCanvas;
  let actual: Values;
  let expected: Values;

  beforeAll(async () => {
    // The CLI host supplies OffscreenCanvas from the same package.
    (globalThis as any).OffscreenCanvas = class {
      constructor(width: number, height: number) {
        const canvas = createCanvas(width, height) as any;
        canvas.convertToBlob ??= async () => new Blob([canvas.toBuffer('image/png')]);
        return canvas;
      }
    };
    actual = await record();
    if (RECORD) {
      if (existsSync(FIXTURE)) throw new Error(`${FIXTURE} exists; the reference is recorded once`);
      writeFileSync(FIXTURE, `${JSON.stringify(actual)}\n`);
    }
    expected = JSON.parse(readFileSync(FIXTURE, 'utf8'));
    if (process.env.CASCADE_RECORD_GEO_PIXELS === '1') {
      expect({ geometry: actual.geometry, svg: actual.svg }).toEqual({ geometry: expected.geometry, svg: expected.svg });
      expected.pixels = actual.pixels;
      writeFileSync(FIXTURE, `${JSON.stringify(expected)}\n`);
    }
  });
  afterAll(() => { (globalThis as any).OffscreenCanvas = previous; });

  it('draws something in every raster case', () => {
    for (const [name, value] of Object.entries<any>(expected.pixels))
      expect(value.ink, name).toBeGreaterThan(50);
  });
  it('keeps every geometry table', () => expect(actual.geometry).toEqual(expected.geometry));
  it('keeps every SVG document', () => expect(actual.svg).toEqual(expected.svg));
  it('keeps every raster pixel', () => expect(actual.pixels).toEqual(expected.pixels));
});
