import { beforeAll, describe, expect, it } from 'vitest';

import { nodeLibraries } from '@/editor/nodeTemplates';
import { initializeNodeLibraries } from '@/nodes/initializeLibraries';

describe('particle nodes in the Studio menu', () => {
  beforeAll(async () => {
    await initializeNodeLibraries();
  });

  it('lists the particle library in the node picker', () => {
    const particles = nodeLibraries.find(library => library.id === 'pop');
    expect(particles?.categories.map(category => [category.label, category.nodes.map(node => node.type)])).toEqual([['Particles', [
      'cascade.pop.Simulate',
      'cascade.pop.Source',
      'cascade.pop.Solver',
      'cascade.pop.NoiseForce',
      'cascade.pop.Separate',
      'cascade.pop.FieldForce',
      'cascade.pop.Trail',
    ]]]);
  });
});
