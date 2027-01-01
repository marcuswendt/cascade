import type { Library } from '../../types/library.types.js';

/** Its own library rather than a category inside Geometry, even though POP
 *  speaks the `geometry` type: the palette is how a person finds a node, and
 *  someone looking for a solver is not looking under shapes. Empty until
 *  `pop/index.ts` adds its nodes, for the reason `geo/library.ts` gives. */
export const popLibrary: Library = { id: 'pop', label: 'Particles', icon: 'Sparkles', categories: [] };
