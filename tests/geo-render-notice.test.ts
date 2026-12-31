/**
 * When `cascade.geo.Render` says that it did not draw the scene's lights or
 * materials. The card's drawing is stood in for.
 */
import { createCanvas } from '@napi-rs/canvas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CAMERA_DEFAULTS, sceneFromGeometry, type Geometry, type Light } from '../packages/contracts/src/index.js';
import { renderDefinition } from '../packages/runtime/src/builtins/geo/render.js';
import { executeRender } from '../packages/runtime/src/builtins/geo/renderExecute.js';
import { boxGeometry } from '../packages/runtime/src/geometry/solids.js';
import { packedGeometry } from './packed-fixture';

function canvas(width: number, height: number) {
  const made = createCanvas(width, height);
  return Object.assign(made, { convertToBlob: async () => new Blob([new Uint8Array(made.toBuffer('image/png'))]) });
}
const card = vi.hoisted(() => ({ draw: undefined as unknown as () => Promise<unknown> }));
vi.mock('../packages/runtime/src/geometry/gpu/index.js', async (original) => ({
  ...(await original<object>()),
  drawOnCard: () => card.draw(),
}));

beforeEach(() => {
  card.draw = async () => canvas(32, 32);
  vi.stubGlobal('OffscreenCanvas', function (width: number, height: number) { return canvas(width, height); });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const SUN: Light = { type: 'distant', translate: [0, 0, 0], direction: [0, -1, 0], color: [1, 1, 1, 1], intensity: 1, coneangle: 45 };
const plain = boxGeometry();
const made = (name: 'rough' | 'metallic' | 'Ce'): Geometry => ({
  ...plain,
  primitive: { ...plain.primitive, [name]: { storage: 'f32', size: 1, data: new Float32Array(plain.primitiveCount).fill(0.5) } },
});

/** What one Render says, and the PNG it wrote. */
async function render(geometry: Geometry, { lights = [], gpu = false, warns = true }: { lights?: Light[]; gpu?: boolean; warns?: boolean } = {}) {
  const said: string[] = [];
  let png = '';
  const props = Object.fromEntries(Object.entries(renderDefinition.props).map(([name, prop]) => [name, (prop as { default: unknown }).default]));
  await executeRender({
    nodeId: 'render',
    inputs: { scene: { ...sceneFromGeometry(geometry), lights }, camera: { ...CAMERA_DEFAULTS, translate: [0, 0, 5] } },
    props: { ...props, size: [32, 32] },
    capabilities: {
      assets: { write: async (bytes: Uint8Array) => { png = Buffer.from(bytes).toString('base64'); return { path: 'a.png' }; } },
      ...(gpu ? { gpu: {} } : {}),
    },
    outputs: { asset: { set() {} }, image: { set() {} } },
    ...(warns ? { warn: (message: string) => said.push(message) } : {}),
  } as never);
  return { said, png };
}

describe('Render in software', () => {
  it('says that lights were not drawn', async () => {
    const { said } = await render(plain, { lights: [SUN] });
    expect(said).toEqual([expect.stringMatching(/lights, and any materials .* were not drawn.*graphics card/)]);
  });

  it.each(['rough', 'metallic', 'Ce'] as const)('says that %s was not drawn', async (name) => {
    expect((await render(made(name))).said).toEqual([expect.stringMatching(/materials .* were not drawn.*no lights.*Add a light/)]);
  });

  it('finds the materials of packed shapes', async () => {
    expect((await render(packedGeometry({ shapes: [made('rough')] }))).said).toHaveLength(1);
    expect((await render(packedGeometry({ shapes: [plain] }))).said).toEqual([]);
  });

  it('says nothing of a scene with neither, and draws the same picture where nobody listens', async () => {
    expect((await render(plain)).said).toEqual([]);
    const { said, png } = await render(made('rough'));
    expect(said).toHaveLength(1);
    expect((await render(made('rough'), { warns: false })).png).toBe(png);
  });
});

describe('Render on the console', () => {
  const camera = { ...CAMERA_DEFAULTS, translate: [0, 0, 5] };
  /** The console lines of one Render, from a fresh module: it says its line once per process. */
  async function lines(environment: 'browser' | 'server', warns: boolean) {
    vi.resetModules();
    const { renderRegistration } = await import('../packages/runtime/src/builtins/geo/render.js');
    const execute = await renderRegistration.loadExecute(environment);
    const props = Object.fromEntries(Object.entries(renderDefinition.props).map(([name, prop]) => [name, (prop as { default: unknown }).default]));
    vi.mocked(console.warn).mockClear();
    await execute({
      nodeId: 'render', inputs: { scene: { ...sceneFromGeometry(plain), lights: [SUN] }, camera }, props: { ...props, size: [32, 32] },
      capabilities: { assets: { write: async () => ({ path: 'a.png' }) } }, outputs: { asset: { set() {} }, image: { set() {} } },
      ...(warns ? { warn() {} } : {}),
    } as never);
    return vi.mocked(console.warn).mock.calls.length;
  }

  it('is quiet where the command line listens, and still speaks in Studio, its loops and the web player', async () => {
    expect(await lines('server', true)).toBe(0);
    expect(await lines('browser', true)).toBe(1);
    expect(await lines('browser', false)).toBe(1);
  });
});

describe('Render on a graphics card', () => {
  it('says nothing when the lights and materials were drawn', async () => {
    expect((await render(made('rough'), { lights: [SUN], gpu: true })).said).toEqual([]);
  });

  it('says that materials need lights', async () => {
    expect((await render(made('rough'), { gpu: true })).said).toEqual([expect.stringContaining('Add a light')]);
  });

  it('says so when the card failed and software drew', async () => {
    card.draw = async () => { throw new Error('lost'); };
    expect((await render(plain, { lights: [SUN], gpu: true })).said).toHaveLength(1);
  });
});
