// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest';
import { sceneFromGeometry, type NodeDefinition } from '../packages/contracts/src/index.js';
import type { DefinitionNodeRegistration } from '../packages/runtime/src/types.js';
import { renderSceneCanvas, startPlayer } from '../src/player/app.js';
import { startEditor } from '../src/player/editor.js';
import { lineShape, packedGeometry } from './packed-fixture';

const MESSAGE = 'Packed copies cannot be drawn yet, and this output has 3 packed copies of 1 shape. Turn them into ordinary geometry with cascade.geo.Unpack first.';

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
  it('refuses to draw them, alone or beside other geometry in a scene', () => {
    const scene = sceneFromGeometry(packedGeometry());
    expect(() => renderSceneCanvas(document, scene, 10, 10)).toThrow(MESSAGE);
    expect(() => renderSceneCanvas(document, { ...scene, geometry: [lineShape(), ...scene.geometry] }, 10, 10)).toThrow(MESSAGE);
  });

  it('shows the message in the player', async () => {
    const root = document.createElement('main');
    await expect(startPlayer({ document: graph(), registrations: [registration], assets: {}, root })).rejects.toThrow(MESSAGE);
    expect(root.textContent).toContain(MESSAGE);
  });

  it('shows the message on its own card under Inspect stages, and the other outputs beside it', async () => {
    const root = document.createElement('main');
    document.body.append(root);
    const outputs = [{ id: 'note', node: 'copies', port: 'note', format: 'json', view: true }];
    try {
      await startEditor({ document: graph({ id: 'packed', title: 'Packed', outputs }), registrations: [registration], assets: {}, root });
      [...root.querySelectorAll('button')].find((item) => item.textContent === 'Inspect stages')!.click();
      await vi.waitFor(() => expect(root.querySelector('.ce-stage')).not.toBeNull());
      const cards = [...root.querySelectorAll('.ce-stage .out')].map((card) => card.textContent);
      expect(cards[0]).toContain(MESSAGE);
      expect(cards[1]).toContain('here');
    } finally {
      root.remove();
    }
  });

  it('shows the message in the exported editor, for the view and for a PNG export', async () => {
    const root = document.createElement('main');
    document.body.append(root);
    const save = vi.fn();
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: save, revokeObjectURL: vi.fn() }));
    const outputs = [{ id: 'png', node: 'copies', port: 'copies', format: 'png', view: true, label: 'Save PNG' }];
    try {
      await startEditor({ document: graph({ id: 'packed', title: 'Packed', outputs }), registrations: [registration], assets: {}, root });
      await vi.waitFor(() => expect(root.textContent).toContain(MESSAGE));
      expect(root.querySelector('.ce-view canvas')).toBeNull();
      const button = [...root.querySelectorAll('button')].find((item) => item.textContent?.includes('Save PNG'))!;
      button.click();
      await vi.waitFor(() => expect(root.textContent).not.toContain('Exporting'));
      expect(root.textContent).toContain(MESSAGE);
      expect(save).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      root.remove();
    }
  });
});
