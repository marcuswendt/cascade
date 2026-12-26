/**
 * Drawing geometry on the graphics card (`@cascade/runtime/draw-gpu`). It takes
 * a device and a texture and knows nothing of the DOM. Load it with `import()`:
 * most graphs, and Studio's first paint, never need it.
 */
export { createImageRenderer, type ImageOptions, type ImageRenderer } from './drawImage.js';
export { drawOnCard } from './drawOnCard.js';
export { isSolid, packCopies, packShape, type ShapeFacts, type ShapePack } from './packCopies.js';
export { packFaces } from './packFaces.js';
export { hasShadedFaces } from '../shade.js';
export { packLines, type LineStyle } from './packLines.js';
export { createViewRenderer, type ShapeMesh, type ViewLayer } from './viewRenderer.js';
