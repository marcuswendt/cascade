/**
 * A loop worker for tests: its real server behind a message channel, so values
 * are cloned as they are between threads, but on this thread.
 */
import { serveLoops, type LoopServerPort } from '@/nodes/definition/loopServe';
import type { LoopWorkerPort } from '@/nodes/definition/loopThread';

export interface StartedWorker { port: LoopWorkerPort; runs: number; ended: boolean }

export function channelWorker(started: StartedWorker[], serve: (port: LoopServerPort) => void = serveLoops): LoopWorkerPort {
  const { port1, port2 } = new MessageChannel();
  serve(port2 as unknown as LoopServerPort);
  const port = port1 as unknown as LoopWorkerPort;
  const worker = { port, runs: 0, ended: false };
  const post = port1.postMessage.bind(port1);
  port.postMessage = (message, transfer = []) => { if ('run' in message) worker.runs += 1; post(message, transfer); };
  port.terminate = () => { worker.ended = true; port1.close(); };
  started.push(worker);
  return port;
}
