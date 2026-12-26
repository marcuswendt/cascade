import { geoNodeRegistrations } from '../../../packages/runtime/src/builtins/geo/index.js';
import { browserAssetCapability } from '../definition/browserCapabilities.js';
import { registerDefinitionNodes } from '../definition/DefinitionNode.js';
import { geoLibrary } from './library.js';
import { solidKernel } from './manifoldKernel.js';
import { controlCategory, shapingCategory, solidCategory, volumeCategory } from './solidLibrary.js';

registerDefinitionNodes(geoNodeRegistrations, { assets: { ...browserAssetCapability, solids: solidKernel } as typeof browserAssetCapability });
geoLibrary.categories.push(solidCategory, controlCategory, shapingCategory, volumeCategory);

export { geoLibrary };
