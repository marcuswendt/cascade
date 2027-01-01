import { geoNodeRegistrations } from '../../../packages/runtime/src/builtins/geo/index.js';
import { browserAssetCapability } from '../definition/browserCapabilities.js';
import { registerDefinitionNodes } from '../definition/DefinitionNode.js';
import { studioCapabilities } from '../definition/projectDefinition.js';
import { geoLibrary } from './library.js';
import { solidKernel } from './manifoldKernel.js';
import { controlCategory, geometryCategory, shapingCategory, solidCategory, volumeCategory } from './solidLibrary.js';

registerDefinitionNodes(geoNodeRegistrations, {
  assets: { ...browserAssetCapability, solids: solidKernel } as typeof browserAssetCapability,
  // `Render` draws shaded scenes on the card where Studio has one.
  get gpu() { return studioCapabilities.gpu; },
});
geoLibrary.categories.push(geometryCategory, solidCategory, controlCategory, shapingCategory, volumeCategory);

export { geoLibrary };
