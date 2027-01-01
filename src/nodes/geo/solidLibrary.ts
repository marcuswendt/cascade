import { controlNodeDefinitions } from '../../../packages/runtime/src/builtins/geo/controlDefinitions.js';
import { geoNodeDefinitions } from '../../../packages/runtime/src/builtins/geo/definitions.js';
import { shapingNodeDefinitions } from '../../../packages/runtime/src/builtins/geo/shapingDefinitions.js';
import { solidNodeDefinitions } from '../../../packages/runtime/src/builtins/geo/solidDefinitions.js';
import { volumeNodeDefinitions } from '../../../packages/runtime/src/builtins/geo/volumeDefinitions.js';
import type { Category } from '../../types/library.types.js';

/** The Geometry library's menu entries, added when `geo/index.ts` loads: apart from `library.ts` because that file is in the first-paint bundle. */
export const geometryCategory: Category = {
  id: 'geometry',
  label: 'Geometry',
  nodes: geoNodeDefinitions.map(([type, { label, icon, description }]) => ({ name: label, icon, description, type })),
};

/** The solid-model nodes. */
export const solidCategory: Category = {
  id: 'solids',
  label: 'Solids',
  nodes: solidNodeDefinitions.map(([type, { label, icon, description }]) => ({ name: label, icon, description, type })),
};

/** The control nodes: choosing and editing parts of a geometry. */
export const controlCategory: Category = {
  id: 'control',
  label: 'Control',
  nodes: controlNodeDefinitions.map(([type, { label, icon, description }]) => ({ name: label, icon, description, type })),
};

/** The shaping nodes: extruding, turning, mirroring and cutting. */
export const shapingCategory: Category = {
  id: 'shaping',
  label: 'Shaping',
  nodes: shapingNodeDefinitions.map(([type, { label, icon, description }]) => ({ name: label, icon, description, type })),
};

/** The volume nodes: from a solid to a volume and back. */
export const volumeCategory: Category = {
  id: 'volumes',
  label: 'Volumes',
  nodes: volumeNodeDefinitions.map(([type, { label, icon, description }]) => ({ name: label, icon, description, type })),
};
