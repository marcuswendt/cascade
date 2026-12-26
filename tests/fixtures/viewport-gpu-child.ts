import { createCanvas } from '@napi-rs/canvas';
import type { Camera, Geometry } from '@cascade/contracts';
import { createDawnGpuHost } from '../../src/cli/headlessGpu';
import { packFaces } from '../../packages/runtime/src/geometry/gpu/packFaces';
import { isSolid, packCopies, packShape } from '../../packages/runtime/src/geometry/gpu/packCopies';
import { packLines, type LineStyle } from '../../packages/runtime/src/geometry/gpu/packLines';
import { createViewRenderer, type ViewLayer } from '../../packages/runtime/src/geometry/gpu/viewRenderer';
import { boxOf } from '../../src/editor/viewport/packedDraw';
import { gridGeometry } from '../../src/editor/viewport/grid';
import { defaultView, viewCameraFor, worldPerPixel, type ViewState } from '../../src/editor/viewport/viewCamera';
import { renderScene } from '../../packages/runtime/src/geometry/render';
import { solidShader } from '../../packages/runtime/src/geometry/shade';
import { packedLayer } from '../../packages/runtime/src/geometry/copies';
import { unpack } from '../../packages/runtime/src/geometry/unpack';
import { packedGeometry } from '../packed-fixture';
import { copyLineScenes, copyScenes } from './viewport-gpu-copies';
import { cube, faces, mesh, random, sphere, strokes, type V } from './viewport-gpu-shapes';

// Executed in a child by tests/viewport-gpu-render.test.ts: a native crash must
// fail one test, not kill the runner. Prints one JSON line; {"skip": reason} and
// exit 0 when this machine has no Dawn or no adapter.
//
//   faces [folder]  every scene drawn both ways and compared; pictures to the folder
//   lines [folder]  the same for lines, dots and the grid
//   copies, copy-lines [folder]  the same for packed copies, also against the scene unpacked
//   copy-bench      ten and a hundred thousand spheres, then boxes to a million
//   line-bench      a hundred thousand and a million segments
//   bench           a frame of a million faces, median ms
const [, , mode = 'faces', folder] = process.argv;

const host = createDawnGpuHost();
let device: GPUDevice;
try {
  await host.ensure();
  device = host.device;
} catch (error) {
  console.log(JSON.stringify({ skip: error instanceof Error ? error.message : String(error) }));
  process.exit(0);
}
const lined = mode.endsWith('lines');
const errors: string[] = [];
device.addEventListener('uncapturederror', (event) => errors.push((event as GPUUncapturedErrorEvent).error.message));

interface Scene { name: string; geometry: Geometry[]; view: Partial<ViewState>; size?: [number, number]; camera?: Partial<Camera>;
  /** Compared with software drawn this many times larger, too: see `finer`. */
  fine?: number }

/** One ring in the plane z = 0: a star, so every other corner is hollow. */
function star(points: number): Geometry {
  const ring = Array.from({ length: points * 2 }, (_, i): V => {
    const reach = i % 2 ? 0.45 : 1.3;
    const turn = (i / points) * Math.PI;
    return [Math.cos(turn) * reach, Math.sin(turn) * reach, 0];
  });
  // A second face on one edge makes both a surface.
  return faces([...ring, [1.2, 1.2, -0.6]], [ring.map((_, i) => i), [1, 0, ring.length]], [[0.9, 0.4, 0.2, 1], [0.2, 0.5, 0.9, 1]]);
}

/** Squares over a wavy ground with jittered corners, none quite flat. */
function ground(side: number, reach: number, rise: number, at: V = [0, 0, 0]): Geometry {
  const next = random(7);
  const positions = new Float64Array((side + 1) ** 2 * 3);
  for (let j = 0; j <= side; j += 1)
    for (let i = 0; i <= side; i += 1) {
      const x = ((i + next() * 0.4) / side - 0.5) * 2 * reach;
      const z = ((j + next() * 0.4) / side - 0.5) * 2 * reach;
      positions.set([at[0] + x, at[1] + Math.sin(x * 2) * Math.cos(z * 2) * rise, at[2] + z], (j * (side + 1) + i) * 3);
    }
  const corners = new Int32Array(side * side * 4);
  const offsets = new Int32Array(side * side + 1);
  for (let face = 0; face < side * side; face += 1) {
    const a = Math.floor(face / side) * (side + 1) + (face % side);
    corners.set([a, a + 1, a + side + 2, a + side + 1], face * 4);
    offsets[face + 1] = face * 4 + 4;
  }
  return mesh(positions, corners, offsets);
}

const far: V = [250_000, -80_000, 400_000];
// Of the cube's faces 1, 3 and 5 are towards the camera: two brighter than 1 and one see-through.
const tones = [[0.9, 0.2, 0.2, 1], [1.8, 1.2, 0.4, 1], [0.2, 0.9, 0.2, 1], [0.2, 0.3, 0.9, 0.5], [0.5, 0.1, 0.6, 1], [0.3, 2.5, 1.1, 1]];

const scenes: Scene[] = [
  { name: 'sphere', geometry: [sphere(100, 100)], view: { distance: 7 } },
  { name: 'cube', geometry: [cube()], view: { distance: 8 } },
  { name: 'concave polygon', geometry: [star(9)], view: { distance: 7 } },
  { name: 'near plane', geometry: [ground(12, 8, 0), cube([0, 0.5, -3], 0.5)], view: { pivot: [0, 0.4, 0], pitch: -8, distance: 1 } },
  { name: 'orthographic', geometry: [sphere(40, 40), cube([1.2, 0.4, 0.5], 0.7)], view: { distance: 7, ortho: true } },
  { name: 'own colours', geometry: [cube([0, 0, 0], 1, tones)], view: { distance: 8 } },
  { name: 'uneven quads', geometry: [ground(60, 2, 0.3)], view: { distance: 8 } },
  { name: 'far from the origin', geometry: [sphere(60, 60, true), cube([1, 0.5, 0.5], 0.6)].map((one) => moved(one, far)), view: { pivot: far, distance: 7 } },
  { name: 'one sample a pixel', geometry: [sphere(40, 40)], view: { distance: 7 }, size: [2400, 1800] },
];

function moved(geometry: Geometry, by: V): Geometry {
  const from = geometry.point.P!.data as Float64Array;
  const { vertexPoints, offsets } = geometry.topology;
  return mesh(from.map((value, i) => value + by[i % 3]!), vertexPoints as Int32Array, offsets as Int32Array);
}

/** Lines fanned out from the middle, so that every slope is there. */
const fan = (widths: readonly number[], count: number, alpha = 1) =>
  strokes(Array.from({ length: count }, (_, i) => {
    const turn = ((i + 0.3) / count) * Math.PI * 2;
    return { points: [[Math.cos(turn) * 0.5, Math.sin(turn) * 0.5, 0], [Math.cos(turn) * 1.6, Math.sin(turn) * 1.6, 0.4]] as V[], colour: [0.9, 0.7, 0.3, alpha], width: widths[i % widths.length]! };
  }));
const scatter = (count: number, reach: number): V[] => {
  const next = random(3);
  return Array.from({ length: count }, () => [(next() - 0.5) * reach, (next() - 0.5) * reach, (next() - 0.5) * reach]);
};

/** Back and forth across the picture, turning sharper each time. */
const zigzag: V[] = Array.from({ length: 14 }, (_, i) => [(i % 2 ? 1.4 : -1.4) * (1 - i * 0.03), 1.3 - 2.6 * (i / 13) ** 0.6, 0]);
const ring = (count: number, reach: number, z = 0): V[] =>
  Array.from({ length: count }, (_, i) => [Math.cos((i / count) * Math.PI * 2) * reach, Math.sin((i / count) * Math.PI * 2) * reach, z]);
/** Round a ball of radius 1, half of it behind. */
const coil: V[] = Array.from({ length: 200 }, (_, i) => [Math.cos(i / 8) * 1.25, i / 77 - 1.3, Math.sin(i / 8) * 1.25]);
const gridFor = (view: Partial<ViewState>, finer = 10) => {
  const whole = { ...defaultView(false), yaw: 35, pitch: -25, ...view };
  // At 10 it all lies in front of the camera; at 1 it is Studio's own.
  return gridGeometry(whole, worldPerPixel(whole, [480, 360]) / finer);
};
const amber = [0.9, 0.7, 0.3, 0.5];

/** Low over the grid, with the camera inside it: most lines have an end behind. */
const low = { yaw: 58, pitch: -4, distance: 1.5 };

const lineScenes: Scene[] = [
  { name: 'thin lines', geometry: [fan([1], 40)], view: { distance: 7 } },
  { name: 'thick lines', fine: 4, geometry: [fan([1.25, 1.5, 2, 3, 8, 14], 24)], view: { distance: 7 } },
  { name: 'dots', fine: 4, geometry: [strokes([], scatter(400, 2.6))], view: { distance: 7 } },
  { name: 'see-through corners', fine: 4, geometry: [strokes([{ points: zigzag, colour: amber, width: 9 }])], view: { distance: 7 } },
  { name: 'thin see-through corners', geometry: [strokes([{ points: zigzag, colour: amber }])], view: { distance: 7 } },
  { name: 'closed', fine: 4, geometry: [strokes([{ points: ring(5, 1.3), colour: amber, width: 12, closed: true }, { points: ring(90, 0.7), colour: amber, width: 6, closed: true }])], view: { distance: 7 } },
  { name: 'partly behind a sphere', geometry: [sphere(60, 60), strokes([{ points: coil, colour: amber }])], view: { distance: 7 } },
  { name: 'dots about a sphere', fine: 4, geometry: [sphere(60, 60), strokes([], scatter(200, 2.8))], view: { distance: 7 } },
  { name: 'wide behind a sphere', geometry: [sphere(60, 60), strokes([{ points: coil, colour: amber, width: 6 }])], view: { distance: 7 } },
  { name: 'grid under a cube', geometry: [gridFor({ distance: 8 }), cube([0, 0.4, 0])], view: { distance: 8 } },
  { name: 'grid alone', geometry: [gridFor({ distance: 8 })], view: { distance: 8 } },
  { name: 'orthographic lines', geometry: [gridFor({ distance: 7, ortho: true }), sphere(60, 60), strokes([{ points: coil }])], view: { distance: 7, ortho: true } },
  { name: 'near plane and very long', geometry: [cube([0, 0.5, -3], 0.5), strokes([
    { points: [[-0.5, 0.2, 5], [0.3, 0.3, -4], [0.8, 0.9, -4], [0.9, 0.2, 5]] },
    // Clear of the cube: software looks for a face only 8,192 times along a line, too few for one this long.
    { points: [[-40_000, 1.7, -5], [40_000, 1.5, -5]] },
    { points: [[0.1, 0.1, 0.99], [2, 1.2, -3]] },
    { points: [[-1, -0.4, -2], [-1, -3, -90_000]] },
  ])], view: { yaw: 0, pivot: [0, 0.4, 0], pitch: -8, distance: 1 } },
  { name: 'grid close by', geometry: [gridFor(low, 1)], view: low },
  { name: 'grid close by and a cube', geometry: [gridFor(low, 1), cube([-0.2, 0, 0.1], 0.2)], view: low },
  // The camera is at z = 1, looking down -z.
  { name: 'paths past the camera', geometry: [cube([0, 0, -3], 0.5), strokes([
    { points: [[-0.9, 0.7, -2], [-0.8, 0.3, 3], [0.6, 0.5, 4], [1, 0.7, -2], [0.4, 1, -3]], colour: amber, width: 9 },
    { points: ring(7, 2).map(([x, y]): V => [x, -0.6, y]), colour: [0.3, 0.7, 0.9, 0.5], width: 5, closed: true },
    // Behind the cube at its far end.
    { points: [[-0.9, -0.2, 2], [0.3, 0.2, -6]], colour: amber, width: 6 },
    { points: [[-1.2, -1, -2.5], [0.1, -0.2, 2.5], [-0.2, -1, -2.5]], colour: amber, width: 3 },
  ])], view: { yaw: 0, pitch: 0, distance: 1 } },
];

const renderer = await createViewRenderer(device, 'rgba8unorm');
const target = (width: number, height: number) =>
  device.createTexture({ size: [width, height], format: 'rgba8unorm', usage: 16 | 1 });

async function pixels(texture: GPUTexture): Promise<Uint8Array> {
  const { width, height } = texture;
  const stride = Math.ceil((width * 4) / 256) * 256;
  const read = device.createBuffer({ size: stride * height, usage: 1 | 8 });
  const encoder = device.createCommandEncoder();
  encoder.copyTextureToBuffer({ texture }, { buffer: read, bytesPerRow: stride }, [width, height]);
  device.queue.submit([encoder.finish()]);
  await read.mapAsync(1);
  const raw = new Uint8Array(read.getMappedRange());
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) out.set(raw.subarray(y * stride, y * stride + width * 4), y * width * 4);
  read.destroy();
  return out;
}

/** Both over the view's dark grey. The software picture is straight alpha, the card's premultiplied. */
async function compare(name: string, software: Uint8ClampedArray, card: Uint8Array, width: number, height: number) {
  const shown = [0, 1, 2].map(() => new Uint8ClampedArray(software.length).fill(255));
  const counts = { covered: 0, over2: 0, over16: 0, over64: 0 };
  let largest = 0;
  for (let i = 0; i < software.length; i += 4) {
    let worst = 0;
    for (let c = 0; c < 3; c += 1) {
      const a = (software[i + c]! * software[i + 3]!) / 255 + 30 * (1 - software[i + 3]! / 255);
      const b = card[i + c]! + 30 * (1 - card[i + 3]! / 255);
      const apart = Math.abs(a - b);
      worst = Math.max(worst, apart);
      shown[0]![i + c] = a;
      shown[1]![i + c] = b;
      shown[2]![i + c] = apart * 8;
    }
    if (software[i + 3] || card[i + 3]) counts.covered += 1;
    if (worst > 2) counts.over2 += 1;
    if (worst > 16) counts.over16 += 1;
    if (worst > 64) counts.over64 += 1;
    largest = Math.max(largest, worst);
  }
  if (folder) {
    const { writeFile } = await import('node:fs/promises');
    const canvas = createCanvas(width * 3, height);
    shown.forEach((data, i) => {
      const image = canvas.getContext('2d').createImageData(width, height);
      image.data.set(data);
      canvas.getContext('2d').putImageData(image, width * i, 0);
    });
    await writeFile(`${folder}/${name.replace(/ /g, '-')}.png`, canvas.toBuffer('image/png'));
  }
  return { name, ...counts, percent: +((100 * (lined ? counts.over16 : counts.over2)) / counts.covered).toFixed(4), largest: Math.round(largest) };
}

type Style = LineStyle & { strokeWidth: number };

function drawn(geometry: Geometry[], camera: Camera, size: readonly [number, number], style: Style): Uint8ClampedArray {
  const canvas = renderScene(geometry, {
    camera, size, ...style, opacity: 1, surface: (w, h) => browserCanvas(w, h) as never, shade: solidShader(), copies: packedLayer,
  }) as never as ReturnType<typeof createCanvas>;
  return canvas.getContext('2d').getImageData(0, 0, size[0], size[1]).data as Uint8ClampedArray;
}

/** A canvas that ignores a width of 0, as a browser's does and this one's does not. */
function browserCanvas(width: number, height: number) {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  const own = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(context), 'lineWidth')!;
  Object.defineProperty(context, 'lineWidth', { get: () => own.get!.call(context), set: (value: number) => { if (value > 0) own.set!.call(context, value); } });
  return canvas;
}

/**
 * The software picture drawn `times` as large and averaged down. This canvas
 * moves the corners of a shape to quarter pixels, which alone puts wide lines and
 * dots more than 16 levels from their true cover; drawn larger, it matters less.
 */
function finer(geometry: Geometry[], camera: Camera, [width, height]: readonly [number, number], style: Style, times: number): Uint8ClampedArray {
  const widen = (one: Geometry): Geometry => (one.packed ? { ...widened(one), packed: { ...one.packed, shapes: one.packed.shapes.map(widened) } } : widened(one));
  const widened = (one: Geometry): Geometry => !one.primitive.width ? one : ({ ...one, primitive: { ...one.primitive, width: { ...one.primitive.width!, data: (one.primitive.width!.data as Float32Array).map((value) => value * times) } } }) as Geometry;
  const wide = geometry.map(widen);
  const large = drawn(wide, camera, [width * times, height * times], { ...style, strokeWidth: style.strokeWidth * times, pointRadius: style.pointRadius * times });
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1) {
      const sum = [0, 0, 0, 0];
      for (let i = 0; i < times * times; i += 1) {
        const at = ((y * times + Math.floor(i / times)) * width * times + x * times + (i % times)) * 4;
        for (let c = 0; c < 3; c += 1) sum[c]! += large[at + c]! * large[at + 3]!;
        sum[3]! += large[at + 3]!;
      }
      const alpha = sum[3]!;
      out.set([...sum.slice(0, 3).map((value) => (alpha ? value / alpha : 0)), alpha / times ** 2], (y * width + x) * 4);
    }
  return out;
}

const held: { destroy(): void }[] = [];
function uploaded(geometry: Geometry, style: LineStyle): ViewLayer {
  if (geometry.packed) {
    const shapes = geometry.packed.shapes.map((shape) => packShape(shape, isSolid(geometry), style));
    const pack = packCopies(geometry, shapes.map(({ facts }) => facts), style);
    const meshes = shapes.map(({ faces, lines }) => ({ faces: faces && renderer.uploadFaces(faces), lines: lines && renderer.uploadLines(lines) }));
    const drawn = renderer.uploadCopies(pack, meshes);
    held.push(drawn, ...meshes.flatMap(({ faces, lines }) => [faces ?? [], lines ?? []].flat()));
    return { ...(pack.rest && uploaded(pack.rest, style)), copies: drawn };
  }
  const [faces, lines] = [packFaces(geometry), packLines(geometry, style)];
  const layer = { faces: faces && renderer.uploadFaces(faces), lines: lines && renderer.uploadLines(lines) };
  held.push(...[layer.faces ?? [], layer.lines ?? []].flat());
  return layer;
}

async function onCard(geometry: readonly Geometry[], camera: Camera, [width, height]: readonly [number, number], style: LineStyle): Promise<Uint8Array> {
  const texture = target(width, height);
  renderer.draw(camera, geometry.map((one) => uploaded(one, style)), texture);
  const card = await pixels(texture);
  texture.destroy();
  held.splice(0).forEach((one) => one.destroy());
  return card;
}

if (!mode.endsWith('bench')) {
  const results = [];
  const style = { stroke: [1, 1, 1, 1] as const, strokeWidth: 1, pointRadius: lined ? 1.5 : 1, drawPoints: lined };
  for (const { name, geometry, view, size = [480, 360] as [number, number], camera: own, fine } of { faces: scenes, lines: lineScenes, copies: copyScenes, 'copy-lines': copyLineScenes }[mode] as Scene[]) {
    const [width, height] = size;
    const camera = { ...viewCameraFor({ ...defaultView(false), yaw: 35, pitch: -25, ...view }, size), ...own };
    const software = drawn(geometry, camera, size, style);
    const card = await onCard(geometry, camera, size, style);
    // Both on the card: how many pixels of a scene of copies differ once they are unpacked.
    const unpacked = mode.startsWith('cop') ? await onCard(geometry.map(unpack), camera, size, style) : card;
    let loose = 0;
    for (let i = 0; i < card.length; i += 4) if ([0, 1, 2, 3].some((c) => Math.abs(card[i + c]! - unpacked[i + c]!) > (lined ? 16 : 2))) loose += 1;
    const direct = await compare(name, software, card, width, height);
    results.push(fine ? { unpacked: loose, ...(await compare(`${name} fine`, finer(geometry, camera, size, style, fine), card, width, height)), name, direct: direct.percent } : { ...direct, unpacked: loose });
  }
  console.log(JSON.stringify({ results, errors }));
} else if (mode === 'copy-bench') {
  const texture = target(750, 1332);
  const times = [];
  const style = { stroke: [1, 1, 1, 1] as const, strokeWidth: 1, pointRadius: 1.5, drawPoints: true };
  for (const [name, shape, count] of [['sphere', sphere(100, 51), 10_000], ['sphere', sphere(100, 51), 100_000], ['box', boxOf(sphere(8, 5)), 300_000], ['box', boxOf(sphere(8, 5)), 1_000_000]] as const) {
    const side = Math.ceil(Math.cbrt(count));
    const geometry = packedGeometry({ shapes: [shape], shape: new Array<number>(count).fill(0) });
    const places = geometry.point.P!.data as Float32Array;
    for (let i = 0; i < count; i += 1) places.set([i % side, Math.floor(i / side) % side, Math.floor(i / side / side)].map((at) => (at / side - 0.5) * 4), i * 3);
    geometry.packed!.transforms.forEach((_, i, all) => (all[i]! *= 1.2 / side));
    const started = performance.now();
    const layer = uploaded(geometry, style);
    await device.queue.onSubmittedWorkDone();
    const ready = performance.now();
    const frames: number[] = [];
    for (let i = 0; i < 9; i += 1) {
      const from = performance.now();
      renderer.draw(viewCameraFor({ ...defaultView(false), yaw: i * 9, pitch: -25, distance: 7 }, [750, 1332]), [layer], texture);
      await pixels(texture);
      frames.push(performance.now() - from);
    }
    const first = frames.shift()!;
    frames.sort((a, b) => a - b);
    times.push({ name, count, faces: count * shape.primitiveCount, readyMs: ready - started, firstMs: first, medianMs: frames[4], maxMs: frames[7] });
    held.splice(0).forEach((one) => one.destroy());
  }
  texture.destroy();
  console.log(JSON.stringify({ times, errors }));
} else if (mode === 'line-bench') {
  const texture = target(750, 1332);
  const times = [];
  for (const [paths, steps] of [[1000, 100], [10_000, 100], [1_000_000, 1]] as const) {
    const next = random(5);
    const geometry = strokes(Array.from({ length: paths }, () => {
      const from = [next() - 0.5, next() - 0.5, next() - 0.5].map((value) => value * 3);
      return { colour: amber, points: Array.from({ length: steps + 1 }, (_, i): V => [from[0]! + i * 0.01, from[1]! + Math.sin(i / 9) * 0.1, from[2]!]) };
    }));
    const started = performance.now();
    const pack = packLines(geometry, { stroke: [1, 1, 1, 1], strokeWidth: 1, pointRadius: 1.5, drawPoints: true })!;
    const packed = performance.now();
    const lines = renderer.uploadLines(pack);
    await device.queue.onSubmittedWorkDone();
    const uploaded = performance.now();
    const frames: number[] = [];
    for (let i = 0; i < 21; i += 1) {
      const from = performance.now();
      renderer.draw(viewCameraFor({ ...defaultView(false), yaw: i * 3, pitch: -25, distance: 7 }, [750, 1332]), [{ lines }], texture);
      await pixels(texture);
      frames.push(performance.now() - from);
    }
    const first = frames.shift()!;
    frames.sort((a, b) => a - b);
    times.push({ paths, segments: lines.count, bytes: lines.bytes, packMs: packed - started, uploadMs: uploaded - packed, firstMs: first, medianMs: frames[10], maxMs: frames[19] });
    lines.destroy();
  }
  texture.destroy();
  console.log(JSON.stringify({ times, errors }));
} else {
  const started = performance.now();
  const pack = packFaces(sphere(1000, 501))!;
  const packed = performance.now();
  const one = renderer.uploadFaces(pack);
  await device.queue.onSubmittedWorkDone();
  const uploaded = performance.now();
  const texture = target(750, 1332);
  const times: number[] = [];
  for (let i = 0; i < 31; i += 1) {
    const from = performance.now();
    // The last ten draw it ten times over, to see that the time follows the faces.
    renderer.draw(viewCameraFor({ ...defaultView(false), yaw: i * 3, pitch: -25, distance: 7 }, [750, 1332]), new Array(i < 21 ? 1 : 10).fill({ faces: one }), texture);
    // Read back, so that the time holds the drawing and not only the asking.
    await pixels(texture);
    times.push(performance.now() - from);
  }
  const first = times.shift()!;
  const tenfold = times.splice(20).sort((a, b) => a - b);
  times.sort((a, b) => a - b);
  console.log(JSON.stringify({ faces: pack.triangles.length / 4, bytes: one.bytes, packMs: packed - started, uploadMs: uploaded - packed, firstMs: first, medianMs: times[10], maxMs: times[19], tenfoldMedianMs: tenfold[5], errors }));
  one.destroy();
  texture.destroy();
}
renderer.destroy();
await host.dispose?.();
