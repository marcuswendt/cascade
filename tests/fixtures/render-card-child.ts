/** Cooks a graph with the CLI's own host, on the card. Prints `no-adapter` when there is none. */
import { createDawnGpuHost } from '../../src/cli/headlessGpu.js';
import { runGraph } from '../../src/cli/runner.js';

const host = createDawnGpuHost();
try {
  await host.ensure();
  await host.dispose();
  await runGraph({ file: process.argv[2]!, json: true });
} catch (error) {
  if (!/WebGPU|Dawn|adapter/i.test(String(error))) throw error;
  console.log('no-adapter');
}
