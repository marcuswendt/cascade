// @vitest-environment jsdom
import { fireEvent, render } from '@testing-library/svelte';
import { expect, it, vi } from 'vitest';
import { validateEditorKeys } from '../../packages/contracts/src/index.js';
import CropTools from '@/editor/viewport/CropTools.svelte';
import { cameraReadout, renamed, withCrop } from '@/editor/viewport/crops';
import { saveBookmarks } from '@/editor/viewport/viewMemory';
import { sharedContextStore } from '@/editor/dockview/renderer';

it('saves, replaces and renames by name, and reads out what the node has', () => {
  const one = withCrop([], ' ', { camera: { yaw: 1 } });
  expect(one[0]!.name).toBe('Crop 1');
  expect(withCrop(one, 'Crop 1', { camera: { yaw: 2 } })).toEqual([{ name: 'Crop 1', camera: { yaw: 2 } }]);
  expect(renamed(withCrop(one, 'B', { camera: {} }), 'B', 'Crop 1')).toBeNull();
  expect(cameraReadout({ yaw: 1.234, pitch: 0 })).toBe('yaw 1.23  pitch 0');
});

it('validates declared crops', () => {
  const codes = (crops: unknown) => validateEditorKeys({ id: 'x', crops } as never).map((issue) => issue.code);
  expect(codes([{ name: 'A', camera: { yaw: 1 }, gate: '4:5' }])).toEqual([]);
  expect(codes([{ name: 'A', camera: {}, gate: '4:0' }])).toEqual(['editor/crops']);
  expect(codes([{ name: 'A', camera: {} }, { name: 'A', camera: {} }])).toEqual(['editor/duplicate-crop']);
});

it('lists declared crops without rename or delete, and keeps a saved one when the slots are written', async () => {
  const map = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) });
  const node = { id: 'n', parameters: [{ name: 'yaw', value: 5 }, { name: 'pitch', value: 6 }] };
  sharedContextStore.set({ graph: { editor: { id: 'x', crops: [{ name: 'Cover', camera: { yaw: 1 } }] } } } as never);
  const view = render(CropTools, { live: () => node as never, nodeId: 'n', camera: { yaw: 5, pitch: 6 } });
  await fireEvent.click(view.getByText('Crops'));
  expect(view.getByText('Cover')).toBeTruthy();
  expect(view.queryByText('Rename')).toBeNull();
  await fireEvent.click(view.getByText('Save'));
  expect(view.getByText('Crop 1')).toBeTruthy();
  const key = Object.keys(JSON.parse([...map.values()][0]!))[0]!;
  saveBookmarks(key, { slots: [], locked: false });
  expect([...map.values()][0]).toContain('"yaw":5');
  await fireEvent.click(view.getByLabelText('Delete Crop 1'));
  expect(view.queryByText('Crop 1')).toBeNull();
});
