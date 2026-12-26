import { expect, it, vi } from 'vitest';
import { Graph } from '@/nodes/Graph';
import { studioCapabilities } from '@/nodes/definition/projectDefinition';
import { initializeNodeLibraries } from '@/nodes/initializeLibraries';
import { createGpuHost } from '../packages/runtime/src/gpu.js';

it('Studio offers Render its graphics card', async () => {
  await initializeNodeLibraries();
  const acquire = vi.fn(async (): Promise<never> => {
    throw new Error('no adapter');
  });
  Object.assign(studioCapabilities, { gpu: createGpuHost({ acquire }) });
  const graph = Graph.fromJSON({
    version: '0.2',
    metadata: { name: 'card' },
    nodes: [{ id: 'render', module: 'cascade.geo.Render', position: [0, 0], source: 'stdlib' }],
    connections: [],
  } as never);
  // The card is asked for before the node runs; with nothing wired in, the run itself fails.
  await graph.nodes[0]!.execute().catch(() => {});
  expect(acquire).toHaveBeenCalled();
});
