import { createCanvas } from '@napi-rs/canvas';
import type { Camera, Geometry } from '@cascade/contracts';
import { createDawnGpuHost } from '../../src/cli/headlessGpu';
import { createFaceRenderer } from '../../src/editor/viewport/gpu/faceRenderer';
import { packFaces } from '../../src/editor/viewport/gpu/packFaces';
import { defaultView, viewCameraFor, type ViewState } from '../../src/editor/viewport/viewCamera';
import { renderScene } from '../../packages/runtime/src/geometry/render';
import { solidShader } from '../../packages/runtime/src/geometry/shade';
import { cube, faces, mesh, random, sphere, type V } from './viewport-gpu-shapes';

// Executed in a child by tests/viewport-gpu-render.test.ts: a native crash must
// fail one test, not kill the runner. Prints one JSON line; {"skip": reason} and
// exit 0 when this machine has no Dawn or no adapter.
//
//   faces [folder]  every scene drawn both ways and compared; pictures to the folder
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
const errors: string[] = [];
device.addEventListener('uncapturederror', (event) => errors.push((event as GPUUncapturedErrorEvent).error.message));

interface Scene { name: string; geometry: Geometry[]; view: Partial<ViewState>; size?: [number, number]; camera?: Partial<Camera> }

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

const renderer = await createFaceRenderer(device, 'rgba8unorm');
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
  return { name, ...counts, percent: +((100 * counts.over2) / counts.covered).toFixed(4), largest: Math.round(largest) };
}

if (mode === 'faces') {
  const results = [];
  for (const { name, geometry, view, size = [480, 360] as [number, number], camera: own } of scenes) {
    const [width, height] = size;
    const camera = { ...viewCameraFor({ ...defaultView(false), yaw: 35, pitch: -25, ...view }, size), ...own };
    const canvas = renderScene(geometry, {
      camera, size, stroke: [1, 1, 1, 1], strokeWidth: 1, opacity: 1, pointRadius: 1, drawPoints: false,
      surface: (w, h) => createCanvas(w, h) as never, shade: solidShader(),
    }) as never as ReturnType<typeof createCanvas>;
    const software = canvas.getContext('2d').getImageData(0, 0, width, height).data as Uint8ClampedArray;
    const meshes = geometry.map((one) => renderer.upload(packFaces(one)!));
    const texture = target(width, height);
    renderer.draw(camera, meshes, texture);
    results.push(await compare(name, software, await pixels(texture), width, height));
    meshes.forEach((one) => one.destroy());
    texture.destroy();
  }
  console.log(JSON.stringify({ results, errors }));
} else {
  const started = performance.now();
  const pack = packFaces(sphere(1000, 501))!;
  const packed = performance.now();
  const one = renderer.upload(pack);
  await device.queue.onSubmittedWorkDone();
  const uploaded = performance.now();
  const texture = target(750, 1332);
  const times: number[] = [];
  for (let i = 0; i < 31; i += 1) {
    const from = performance.now();
    // The last ten draw it ten times over, to see that the time follows the faces.
    renderer.draw(viewCameraFor({ ...defaultView(false), yaw: i * 3, pitch: -25, distance: 7 }, [750, 1332]), new Array(i < 21 ? 1 : 10).fill(one), texture);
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
