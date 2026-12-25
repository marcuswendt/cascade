import { geoNodeRegistrations } from '../../../packages/runtime/src/builtins/geo/index.js';
import { browserAssetCapability } from '../definition/browserCapabilities.js';
import { registerDefinitionNodes } from '../definition/DefinitionNode.js';
import { geoLibrary } from './library.js';
import { solidCategory } from './solidLibrary.js';

registerDefinitionNodes(geoNodeRegistrations, { assets: browserAssetCapability });
geoLibrary.categories.push(solidCategory);

export { geoLibrary };
