import type { Library } from '../../types/library.types.js';

/** Empty until `geo/index.ts` adds its categories, before Studio mounts: this file is in the first-paint bundle, and the definitions the menu reads are not. */
export const geoLibrary: Library = { id: 'geo', label: 'Geometry', icon: 'Shapes', categories: [] };
