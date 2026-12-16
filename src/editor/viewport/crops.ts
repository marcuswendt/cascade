import type { EditorCrop, EditorDeclaration } from '../../../packages/contracts/src/index.js';
import type { CameraRole, CameraValues } from './paramCamera';
import type { SavedCrop } from './viewMemory';

/** Crops the graph declares for this node: those naming it, and those naming none. */
export const declaredCrops = (editor: EditorDeclaration | undefined, node: string): readonly EditorCrop[] =>
  (Array.isArray(editor?.crops) ? editor.crops : []).filter((crop) => crop.node === undefined || crop.node === node);

/** Saved under its name, replacing one of the same name; an empty name becomes the next free `Crop n`. */
export function withCrop(crops: readonly SavedCrop[], name: string, view: Omit<SavedCrop, 'name'>): SavedCrop[] {
  let label = name.trim();
  for (let n = crops.length + 1; !label || (!name.trim() && crops.some((crop) => crop.name === label)); n++) label = `Crop ${n}`;
  const next = { name: label, ...view };
  return crops.some((crop) => crop.name === label) ? crops.map((crop) => (crop.name === label ? next : crop)) : [...crops, next];
}

/** The list with one renamed, or null when the name is empty or another crop has it. */
export function renamed(crops: readonly SavedCrop[], from: string, to: string): SavedCrop[] | null {
  const name = to.trim();
  if (!name || (name !== from && crops.some((crop) => crop.name === name))) return null;
  return crops.map((crop) => (crop.name === from ? { ...crop, name } : crop));
}

const LABELS: ReadonlyArray<readonly [CameraRole, string]> = [
  ['mode', ''], ['yaw', 'yaw'], ['pitch', 'pitch'], ['distance', 'dist'], ['fov', 'fov'], ['zoom', 'zoom'], ['panX', 'x'], ['panY', 'y'],
];

/** The HUD's camera line: only the values the node has. */
export const cameraReadout = (values: CameraValues): string => LABELS.flatMap(([role, label]) => {
  const value = values[role];
  return value === undefined ? [] : [`${label} ${typeof value === 'number' ? Math.round(value * 100) / 100 : value}`.trim()];
}).join('  ');
