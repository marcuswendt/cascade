import { sceneNodeRegistrations } from '../../../packages/runtime/src/builtins/scene/index.js';
import { registerDefinitionNodes } from '../definition/DefinitionNode.js';

registerDefinitionNodes(sceneNodeRegistrations, {});

export { sceneLibrary } from './library.js';
