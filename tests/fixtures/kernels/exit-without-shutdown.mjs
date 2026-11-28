// Runs one job on the worker pool and returns without shutting it down: the process must still exit.
// argv: <pool.js path> <testKernels.mjs path>
import { pathToFileURL } from 'node:url';

const [, , poolPath, kernelPath] = process.argv;
const { bandKernel, runBandKernel } = await import(pathToFileURL(poolPath).href);
const kernel = bandKernel(pathToFileURL(kernelPath), 'stamp', () => {
  throw new Error('ran in thread');
});
const data = await runBandKernel({ kernel, props: { tag: 1 }, width: 64, height: 64, minPixels: 0 });
console.log('bytes', data.length);
