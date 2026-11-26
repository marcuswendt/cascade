import type { Library } from '@/types/library.types';

/**
 * Image library definition
 * A collection of nodes for image processing and generation
 */
export const imageLibrary: Library = {
  id: 'image',
  label: 'Image',
  icon: 'Palette',
  categories: [
    {
      id: 'create',
      label: 'Create',
      nodes: [
        { name: 'File', icon: 'FileImage', description: 'Load images from files', type: 'Image' },
        { name: 'Cairn Asset', icon: 'FileImage', description: 'An image asset from Cairn, by address (headless only)', type: 'CairnAsset' },
        { name: 'Color', icon: 'Square', description: 'Create a solid color canvas', type: 'Color' },
        { name: 'Checkers', icon: 'Grid', description: 'Generate a checkerboard pattern', type: 'Checkers' },
        { name: 'Noise', icon: 'Cloud', description: 'Generate procedural noise patterns', type: 'Noise' },
        { name: 'Ramp', icon: 'Gradient', description: 'Generate color ramps', type: 'Ramp' },
        { name: 'Text', icon: 'Type', description: 'Render text with customizable font and style', type: 'Text' }
      ]
    },
    {
      id: 'filter',
      label: 'Filter',
      nodes: [
        { name: 'Blur', icon: 'Droplets', description: 'Gaussian blur', type: 'Blur' },
        { name: 'Normal Map', icon: 'Box', description: 'Compute normal map from height map', type: 'NormalMap' }
      ]
    },
    {
      id: 'transform',
      label: 'Transform',
      nodes: [
        { name: 'Transform', icon: 'Move', description: '2D rotation, translation, and scaling', type: 'Transform' },
        { name: 'Resize', icon: 'Maximize2', description: 'Scale or resize an image', type: 'Resize' },
        { name: 'Crop', icon: 'Crop', description: 'Cut a rectangle, or cover a size around a focus point', type: 'Crop' }
      ]
    },
    {
      id: 'composite',
      label: 'Composite',
      nodes: [
        { name: 'Composite', icon: 'Layers', description: 'Blend two images together', type: 'Composite' },
        { name: 'Stack', icon: 'Layers', description: 'Combine many images: multiply, overprint, mean, max', type: 'Stack' },
        { name: 'Folder', icon: 'Folder', description: 'Every file in a folder matching a pattern', type: 'Folder' },
        { name: 'Contact Sheet', icon: 'LayoutGrid', description: 'Lay images out as one labelled grid', type: 'ContactSheet' }
      ]
    }
  ]
};
