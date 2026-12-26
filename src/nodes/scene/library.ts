import { sceneNodeRegistrations } from '../../../packages/runtime/src/builtins/scene/index.js';
import type { Library } from '../../types/library.types.js';

export const sceneLibrary: Library = {
  id: 'scene',
  label: 'Scene',
  icon: 'Lightbulb',
  categories: [{
    id: 'scene',
    label: 'Scene',
    nodes: sceneNodeRegistrations.map(({ moduleId, definition }) => ({
      name: definition.label ?? moduleId,
      icon: definition.icon ?? 'Box',
      description: definition.description ?? '',
      type: moduleId,
    })),
  }],
};
