import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { createCanvas } from '@napi-rs/canvas';
import { LIGHT_DEFAULTS, type Color, type Geometry, type Light } from '@cascade/contracts';
import { createDawnGpuHost } from '../../src/cli/headlessGpu';
import { createImageRenderer, type ImageOptions } from '../../packages/runtime/src/geometry/gpu/drawImage';
import { packedLayer } from '../../packages/runtime/src/geometry/copies';
import { renderScene, renderToPng, type DrawingSurface } from '../../packages/runtime/src/geometry/render';
import { solidShader } from '../../packages/runtime/src/geometry/shade';
import { defaultView, viewCameraFor } from '../../src/editor/viewport/viewCamera';
import { copyScenes } from './viewport-gpu-copies';
import { cube, sphere, strokes, type V } from './viewport-gpu-shapes';

// Executed in a child by tests/viewport-gpu-render.test.ts, like viewport-gpu-child.ts.
//
//   images [folder]  Render's pictures from the card and from software, compared
//   failures         what the card refuses or cannot finish, and what is left on it after
//   image-bench      about a million faces, both ways, ms
//   lights [folder]  a ball of radius 1 under each kind of light, sampled
const [, , mode = 'images', folder] = process.argv;

const host = createDawnGpuHost();
try {
  await host.ensure();
} catch (error) {
  console.log(JSON.stringify({ skip: error instanceof Error ? error.message : String(error) }));
  process.exit(0);
}
const { device } = host;
const errors: string[] = [];
device.addEventListener('uncapturederror', (event) => errors.push((event as GPUUncapturedErrorEvent).error.message));

const surface = (width: number, height: number) => createCanvas(width, height) as never as DrawingSurface;
const options = (size: readonly [number, number], more: Partial<ImageOptions> = {}): ImageOptions => ({
  camera: viewCameraFor({ ...defaultView(false), yaw: 35, pitch: -25, distance: 7 }, [size[0], size[1]]),
  size, stroke: [0.1, 0.4, 0.9, 1], strokeWidth: 1, opacity: 1, pointRadius: 2, drawPoints: false, surface, ...more,
});
const software = (geometry: readonly Geometry[], { fill, ...rest }: ImageOptions) =>
  renderScene(geometry, { ...rest, shade: solidShader(fill), copies: packedLayer });

const amber: Color = [0.9, 0.7, 0.3, 0.6];
/** Round a ball of radius 1, half of it behind, and crossing itself on the screen. */
const coil = Array.from({ length: 200 }, (_, i): V => [Math.cos(i / 8) * 1.25, i / 77 - 1.3, Math.sin(i / 8) * 1.25]);
const star = Array.from({ length: 24 }, (_, i) => {
  const turn = (i / 24) * Math.PI;
  return { points: [[-Math.cos(turn) * 1.6, -Math.sin(turn) * 1.6, 0], [Math.cos(turn) * 1.6, Math.sin(turn) * 1.6, 0.4]] as V[] };
});
const loose = Array.from({ length: 60 }, (_, i): V => [Math.sin(i * 7) * 1.5, Math.cos(i * 5) * 1.5, Math.sin(i * 3) * 1.5]);
const size = [480, 360] as const;

if (mode === 'images') {
  const renderer = await createImageRenderer(device);
  const mixed = [sphere(60, 60), strokes([{ points: coil, colour: amber }], loose)];
  const results = [];
  for (const [name, geometry, asked] of [
    ['transparent background', [sphere(60, 60), cube([1.2, 0.4, 0.5], 0.7)], options(size, { fill: [0.8, 0.3, 0.2, 1] })],
    ['background', mixed, options(size, { background: [0.1, 0.2, 0.3, 1], drawPoints: true })],
    ['see-through background', mixed, options(size, { background: [0.9, 0.5, 0.1, 0.4] })],
    ['opacity', mixed, options(size, { opacity: 0.45, drawPoints: true })],
    ['opacity over a background', mixed, options(size, { opacity: 0.45, background: [0.9, 0.5, 0.1, 0.6] })],
    ['crossing lines with opacity', [strokes(star)], options(size, { opacity: 0.3 })],
    ['width 0', [strokes(star), strokes([{ points: coil }])], options(size, { strokeWidth: 0 })],
    ['packed copies', copyScenes[0]!.geometry, options(size, { fill: [0.3, 0.7, 0.4, 0.8], opacity: 0.7, background: [1, 1, 1, 1] })],
    ['4096', mixed, options([4096, 4096], { background: [0.1, 0.2, 0.3, 1] })],
  ] as [string, Geometry[], ImageOptions][]) {
    const pictures = [software(geometry, asked), await renderer.draw(geometry, asked)];
    const [a, b] = pictures.map((one) => one.getContext('2d')!.getImageData(0, 0, one.width, one.height).data) as [Uint8ClampedArray, Uint8ClampedArray];
    const empty = software([], asked).getContext('2d')!.getImageData(0, 0, 1, 1).data;
    const counts = { covered: 0, over2: 0, over16: 0, largest: 0 };
    for (let i = 0; i < a.length; i += 4) {
      // With the alpha multiplied in, as they look over anything. Colour under no alpha says nothing.
      let apart = Math.abs(a[i + 3]! - b[i + 3]!);
      for (let c = 0; c < 3; c += 1) apart = Math.max(apart, Math.abs(a[i + c]! * a[i + 3]! - b[i + c]! * b[i + 3]!) / 255);
      if ([0, 1, 2, 3].some((c) => a[i + c] !== empty[c] || b[i + c] !== empty[c])) counts.covered += 1;
      if (apart > 2) counts.over2 += 1;
      if (apart > 16) counts.over16 += 1;
      counts.largest = Math.max(counts.largest, apart);
    }
    results.push({ name, size: [pictures[1]!.width, pictures[1]!.height], same: a.length === b.length, ...counts, percent2: (100 * counts.over2) / counts.covered, percent16: (100 * counts.over16) / counts.covered });
    if (folder) for (const [i, one] of pictures.entries()) await writeFile(`${folder}/${name.replace(/ /g, '-')}-${i ? 'card' : 'software'}.png`, await renderToPng(one));
  }
  renderer.destroy();
  console.log(JSON.stringify({ results, errors }));
} else if (mode === 'failures') {
  let limits: Record<string, number> = {};
  const live = new Set<object>();
  /** The device, with limits of our own and an account of what it has made. */
  const watched = new Proxy(device, {
    get(target, key) {
      if (key === 'limits') return new Proxy(target.limits, { get: (own, name) => limits[name as string] ?? Reflect.get(own, name, own) });
      const value = Reflect.get(target, key, target) as unknown;
      if (typeof value !== 'function') return value;
      return (...values: unknown[]) => {
        const made = value.apply(target, values) as { destroy(): void };
        if (key === 'createBuffer' || key === 'createTexture') {
          const destroy = made.destroy.bind(made);
          live.add(made);
          made.destroy = () => { live.delete(made); destroy(); };
        }
        return made;
      };
    },
  });
  const renderer = await createImageRenderer(watched);
  const kept = live.size;
  const scene = [sphere(60, 60), ...copyScenes[0]!.geometry, strokes([{ points: coil }])];
  const attempt = async (name: string, asked: ImageOptions, own: Record<string, number> = {}) => {
    limits = own;
    const outcome = await renderer.draw(scene, asked).then(() => 'drawn', (error: Error) => error.message);
    limits = {};
    return { name, outcome, left: live.size - kept };
  };
  const { maxTextureDimension2D: side } = device.limits;
  const results = [
    await attempt('ordinary', options(size)),
    await attempt('too wide', options([side + 1, 16])),
    await attempt('too many bytes to hand back', options([4096, 4096]), { maxBufferSize: 2 ** 25 }),
    await attempt('too large a geometry', options(size), { maxStorageBufferBindingSize: 2 ** 12 }),
    // Past the check, so that the card itself says no.
    await attempt('refused by the card', options([side + 1, 16]), { maxTextureDimension2D: 2 ** 20 }),
    await attempt('ordinary again', options(size)),
  ];
  const during = attempt('lost while drawing', options(size));
  device.destroy();
  results.push(await during, await attempt('lost before', options(size)));
  results.push({ name: 'renderer on a lost device', outcome: await createImageRenderer(device).then((late) => late.draw(scene, options(size))).then(() => 'drawn', (error: Error) => error.message), left: 0 });
  console.log(JSON.stringify({ results, errors }));
} else if (mode === 'lights') {
  const renderer = await createImageRenderer(device);
  const ball = [sphere(120, 90)];
  const front = options([256, 256], { camera: viewCameraFor({ ...defaultView(false), yaw: 0, pitch: 0, distance: 4 }, [256, 256]), fill: [0.8, 0.6, 0.4, 1] });
  const lamp = (more: Partial<Light>): Light => ({ ...LIGHT_DEFAULTS, ...more });
  const results: Record<string, { left: number[]; middle: number[]; right: number[]; covered: number; bytes: string }> = {};
  for (const [name, lights] of [
    ['none', undefined],
    ['empty', []],
    // As the Light node makes one with nothing wired or set.
    ['new light', [lamp({ translate: [0, 0, 5] })]],
    ['ambient', [lamp({ type: 'ambient' })]],
    ['distant from the right', [lamp({ type: 'distant', direction: [-1, 0, 0] })]],
    ['distant, half as strong and a stop up', [lamp({ type: 'distant', direction: [-1, 0, 0], intensity: 0.5, exposure: 1 })]],
    ['point on the left', [lamp({ translate: [-2.5, 0, 1] })]],
    ['point on the left, far', [lamp({ translate: [-250, 0, 100] })]],
    ['spot', [lamp({ type: 'spot', translate: [0, 0, 4], coneangle: 12 })]],
    ['spot turned away', [lamp({ type: 'spot', translate: [0, 0, 4], direction: [0, 0, 1] })]],
    ['red and blue', [lamp({ type: 'distant', direction: [1, 0, -1], color: [1, 0, 0, 1] }), lamp({ type: 'distant', direction: [-1, 0, -1], color: [0, 0, 1, 1] })]],
  ] as [string, Light[] | undefined][]) {
    const picture = await renderer.draw(ball, { ...front, ...(lights && { lights }) });
    const context = picture.getContext('2d')!;
    const pixel = (x: number) => [...context.getImageData(x, 128, 1, 1).data];
    const data = context.getImageData(0, 0, 256, 256).data;
    let covered = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] === 255) covered += 1;
    const png = await renderToPng(picture);
    results[name] = { left: pixel(70), middle: pixel(128), right: pixel(186), covered, bytes: createHash('sha256').update(data).digest('hex') };
    if (folder) await writeFile(`${folder}/${name.replace(/,? /g, '-')}.png`, png);
  }
  const refused = await renderer.draw(ball, { ...front, lights: Array.from({ length: 33 }, () => lamp({})) }).then(() => 'drawn', (error: Error) => error.message);
  renderer.destroy();
  console.log(JSON.stringify({ results, refused, errors }));
} else {
  const geometry = [sphere(1000, 501)];
  const asked = options([1280, 720]);
  const timed = async (work: () => unknown) => {
    const from = performance.now();
    await work();
    return Math.round(performance.now() - from);
  };
  let renderer: Awaited<ReturnType<typeof createImageRenderer>>;
  const pipelines = await timed(async () => { renderer = await createImageRenderer(device); });
  const card = [];
  const plain = [];
  for (let i = 0; i < 5; i += 1) {
    card.push(await timed(() => renderer.draw(geometry, asked)));
    plain.push(await timed(() => software(geometry, asked)));
  }
  console.log(JSON.stringify({ faces: geometry[0]!.primitiveCount, pipelines, card, software: plain, errors }));
}
await host.dispose();
