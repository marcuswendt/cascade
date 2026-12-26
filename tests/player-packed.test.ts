// @vitest-environment jsdom

import { createCanvas, type Canvas } from '@napi-rs/canvas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sceneFromGeometry, type NodeDefinition, type Scene } from '../packages/contracts/src/index.js';
import { unpack } from '../packages/runtime/src/geometry/unpack.js';
import type { DefinitionNodeRegistration } from '../packages/runtime/src/types.js';
import { renderSceneCanvas, startPlayer } from '../src/player/app.js';
import { startEditor } from '../src/player/editor.js';
import { lineShape, packedGeometry } from './packed-fixture';

/** jsdom draws nothing, so each canvas is backed by a real one of the same size. */
const backing = new WeakMap<HTMLCanvasElement, Canvas>();

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    let real = backing.get(this);
    if (!real || real.width !== this.width || real.height !== this.height) backing.set(this, (real = createCanvas(this.width, this.height)));
    return real.getContext('2d') as never;
  });
});
afterEach(() => vi.restoreAllMocks());

const pixels = (scene: Scene) => {
  const canvas = renderSceneCanvas(document, scene, 64, 64);
  return Array.from(canvas.getContext('2d')!.getImageData(0, 0, 64, 64).data);
};

/** Packed copies out of an `any` port, which no node refuses. */
const definition = {
  apiVersion: 1,
  runsOn: 'portable',
  outputs: { copies: { kind: 'data', type: 'any' }, note: { kind: 'data', type: 'any' } },
} as const satisfies NodeDefinition;

const registration = {
  kind: 'definition-v1',
  moduleId: 'project.Copies',
  definition,
  loadExecute: async () => async (context) => {
    context.outputs.copies.set(packedGeometry());
    context.outputs.note.set({ still: 'here' });
  },
} satisfies DefinitionNodeRegistration<typeof definition>;

const graph = (editor?: object) => ({
  version: '0.2',
  nodes: [{ id: 'copies', module: registration.moduleId }],
  connections: [],
  ...(editor ? { editor } : {}),
}) as never;

describe('packed copies in the player and the exported editor', () => {
  it('draws them as unpacked, alone or beside other geometry in a scene', () => {
    const scene = sceneFromGeometry(packedGeometry());
    for (const one of [scene, { ...scene, geometry: [lineShape(), ...scene.geometry] }]) {
      const drawn = pixels(one);
      expect(drawn).toEqual(pixels({ ...one, geometry: one.geometry.map(unpack) }));
      expect(drawn.some((value) => value > 0)).toBe(true);
    }
  });

  it('shows them in the player', async () => {
    const root = document.createElement('main');
    await startPlayer({ document: graph(), registrations: [registration], assets: {}, root });
    expect(root.querySelector('canvas')).not.toBeNull();
    expect(root.textContent).not.toContain('cascade.geo.Unpack');
  });

  it('shows them in the exported editor, and saves them as a PNG', async () => {
    const root = document.createElement('main');
    document.body.append(root);
    const saved = vi.fn(() => 'blob:saved');
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: saved, revokeObjectURL: vi.fn() }));
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, done) {
      done(new Blob([new Uint8Array(backing.get(this)!.toBuffer('image/png'))], { type: 'image/png' }));
    });
    const outputs = [{ id: 'png', node: 'copies', port: 'copies', format: 'png', view: true, label: 'Save PNG' }];
    try {
      await startEditor({ document: graph({ id: 'packed', title: 'Packed', outputs }), registrations: [registration], assets: {}, root });
      await vi.waitFor(() => expect(root.querySelector('.ce-view canvas')).not.toBeNull());
      const button = [...root.querySelectorAll('button')].find((item) => item.textContent?.includes('Save PNG'))!;
      button.click();
      await vi.waitFor(() => expect(saved).toHaveBeenCalled());
    } finally {
      vi.unstubAllGlobals();
      root.remove();
    }
  });
});
