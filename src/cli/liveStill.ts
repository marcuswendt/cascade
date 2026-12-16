/**
 * The live view of a single-frame cook: `<out>/live.json` and `<out>/live.png`,
 * the same two files and keys `cascade render` writes (see `liveWriter`), for
 * a graph that is one long cook rather than a frame loop.
 *
 * Progress counts nodes: `done`/`total` are nodes finished of nodes in the
 * graph (a cached node counts, it is finished), `frame` is null. `live.png` is
 * the newest image any finished node handed over, at most 1280 px wide, so the
 * preview follows the cook through the graph. Throttled to one write every
 * 3 s and only once a cook has run that long (a fast one leaves no files), the
 * final state then always writes; never throws, a preview that cannot be
 * written warns once and the cook carries on.
 *
 * Only for a watcher (`watched`: `cascade run --live`, or `CAIRN_JOB` set):
 * otherwise nothing is decoded or written, so `--out` holds only the outputs
 * asked for. Cairn's job card reads `live.png`/`live.json` from the folder a
 * job registered with `cairn jobs open --live <out>`, which is `--out` itself.
 */
import * as fs from 'fs/promises';
import * as path from 'path';
import type { LoadedCascadeGraph } from '../../packages/runtime/src/types.js';
import { imagePath } from './sequence.js';

/** `live.json`, shared by `cascade render` (frames) and a single-frame cook (nodes). */
export interface LiveProgress {
  state: 'running' | 'done' | 'failed';
  job?: string;
  done: number;
  total: number;
  percent: number;
  fps: number;
  elapsedMs: number;
  etaMs: number | null;
  /** The frame number `live.png` shows; null for a single-frame cook. */
  frame: number | null;
  updatedAt: string;
  /** Set when state is `failed`. */
  error?: string;
}

const EVERY_MS = 3000;
const WIDTH = 1280;
const IMAGE = /\.(png|jpe?g|webp|tiff?)$/i;

export interface LiveStill {
  /** Follow one loaded graph's node events. Returns the unsubscribe. */
  attach(graph: LoadedCascadeGraph): () => void;
  /** The cook ended: always writes the final state. */
  finish(state: 'done' | 'failed', error?: string): Promise<void>;
}

export function liveStill(
  dir: string,
  resolveMedia: (relative: string) => string,
  job: string | undefined,
  warn: (line: string) => void,
  watched: boolean,
): LiveStill {
  if (!watched) return { attach: () => () => {}, finish: async () => {} };
  const started = performance.now();
  let total = 0;
  let done = 0;
  let image: string | null = null;
  let last = performance.now();
  let wrote = false;
  let writing: Promise<void> = Promise.resolve();
  let warned = false;
  let shown: string | null = null;

  const atomic = async (name: string, data: string | Buffer) => {
    const tmp = path.join(dir, `.${name}.${process.pid}.tmp`);
    await fs.writeFile(tmp, data);
    await fs.rename(tmp, path.join(dir, name));
  };
  const write = (state: LiveProgress['state'], error?: string): Promise<void> => {
    writing = writing.then(async () => {
      try {
        await fs.mkdir(dir, { recursive: true });
        if (image && image !== shown) {
          const { default: sharp } = await import('sharp');
          await atomic('live.png', await sharp(image).resize({ width: WIDTH, withoutEnlargement: true }).png().toBuffer());
          shown = image;
        }
        const elapsedMs = performance.now() - started;
        const rate = elapsedMs > 0 ? done / (elapsedMs / 1000) : 0;
        const progress: LiveProgress = {
          state, ...(job ? { job } : {}), done, total,
          percent: state === 'done' ? 100 : total ? Math.floor((done / total) * 100) : 0,
          fps: Math.round(rate * 100) / 100, elapsedMs: Math.round(elapsedMs),
          etaMs: state === 'running' && done > 0 && total > done ? Math.round(((total - done) / rate) * 1000) : null,
          frame: null, updatedAt: new Date().toISOString(),
          ...(error ? { error } : {}),
        };
        await atomic('live.json', `${JSON.stringify(progress, null, 2)}\n`);
      } catch (e) {
        if (!warned) warn(`Could not write the live preview in ${dir}: ${e instanceof Error ? e.message : e}`);
        warned = true;
      }
    });
    return writing;
  };

  return {
    attach(graph) {
      total = graph.inspect().nodes.length;
      return graph.subscribe((event) => {
        if (event.type === 'run:start') last = performance.now();
        else if (event.type === 'node:complete') {
          done += 1;
          try {
            for (const value of graph.getOutputs(event.nodeId).values()) {
              const raw = imagePath(value);
              if (raw && IMAGE.test(raw)) { image = path.isAbsolute(raw) ? raw : resolveMedia(raw.replace(/^\.\//, '')); break; }
            }
          } catch { /* a node with no readable outputs just has no preview */ }
          const now = performance.now();
          if (now - last >= EVERY_MS) { last = now; wrote = true; void write('running'); }
        }
      });
    },
    // A cook that finished inside the first interval never showed a preview: leave no files.
    finish: (state, error) => (wrote ? write(state, error) : writing),
  };
}
