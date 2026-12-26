/** The entry of the browser worker that cooks loops: see `loopThread.ts`, which starts it. */
import { serveLoops, type LoopServerPort } from './loopServe.js';

serveLoops(globalThis as unknown as LoopServerPort);
