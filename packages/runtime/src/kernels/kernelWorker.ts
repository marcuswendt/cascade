/**
 * The worker thread of the band-kernel pool (`pool.ts`): imports the kernel
 * module named in each message, runs the band, and hands the pixels back by
 * transfer. A thrown error goes back as a message, so the node reports it.
 * (`node:worker_threads` is imported by a variable: the runtime package imports
 * contracts alone, and a bundler for the browser must not follow it.)
 */
import type { BandKernel, BandTask } from "./types.js";

interface Request {
  readonly id: number;
  readonly module: string;
  readonly name: string;
  readonly task: BandTask;
}

interface Port {
  on(event: "message", listener: (message: Request) => void): void;
  postMessage(message: unknown, transfer?: ArrayBuffer[]): void;
}

const specifier = "node:worker_threads";
const { parentPort } = (await import(/* @vite-ignore */ specifier)) as { parentPort: Port };

parentPort.on("message", async (request) => {
  try {
    const module = (await import(/* @vite-ignore */ request.module)) as Record<string, BandKernel | undefined>;
    const kernel = module[request.name];
    if (typeof kernel !== "function") throw new Error(`kernel ${request.name} is not exported by ${request.module}`);
    const { data } = kernel(request.task);
    // Copy out of a view that is not the whole buffer, so a transfer never sends more than the band.
    const owned = data.byteOffset === 0 && data.byteLength === data.buffer.byteLength ? data : data.slice();
    parentPort.postMessage({ id: request.id, data: owned }, [owned.buffer as ArrayBuffer]);
  } catch (caught) {
    const error = caught instanceof Error ? caught : new Error(String(caught));
    parentPort.postMessage({ id: request.id, error: { message: error.message, stack: error.stack, name: error.name } });
  }
});
