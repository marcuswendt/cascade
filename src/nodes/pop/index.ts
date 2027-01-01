import { popNodeDefinitions } from '../../../packages/runtime/src/builtins/pop/definitions.js';
import { popNodeRegistrations } from '../../../packages/runtime/src/builtins/pop/index.js';
import { registerDefinitionNodes } from '../definition/DefinitionNode.js';
import { popLibrary } from './library.js';

// Registered with no capabilities: every POP node is `portable` and pure
// arithmetic over geometry, which is the property that lets the same node cook
// in Studio and under `cascade run --frames` with nothing swapped.
registerDefinitionNodes(popNodeRegistrations, {});

popLibrary.categories.push({
  id: 'pop',
  label: 'Particles',
  nodes: popNodeDefinitions.map(([type, { label, icon, description }]) => ({ name: label, icon, description, type })),
});

export { popLibrary };
