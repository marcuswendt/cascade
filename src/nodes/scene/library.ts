import type { Library } from '../../types/library.types.js';

// Written out, not read from the definitions: the menu is in Studio's first paint and they are not.
export const sceneLibrary: Library = {
  id: 'scene',
  label: 'Scene',
  icon: 'Lightbulb',
  categories: [{
    id: 'scene',
    label: 'Scene',
    nodes: [
      { name: 'Scene', icon: 'Box', description: 'Geometry, a camera and lights, assembled into a scene.', type: 'cascade.scene.Scene' },
      { name: 'Light', icon: 'Lightbulb', description: "A light, following Houdini's /obj/hlight.", type: 'cascade.scene.Light' },
    ],
  }],
};
