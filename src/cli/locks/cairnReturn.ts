/**
 * `cascade return <lock> --asset <id>`: render a lock and hand the file back to
 * Cairn as the piece's next version.
 *
 * It replays the lock (its own stored code, graph and seed), takes the first
 * raster output, and runs
 * `cairn assets version <asset> --file F --graph <graph file> --lock <lock id>`.
 * A replay that does not match the lock's fingerprints still returns, with
 * `replay: "mismatch"` in the result, so the caller can say so.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { runCairn, type RunCairn } from '../cairnAssets.js';
import { readLock, replayLock, type ReplayResult } from './lock.js';

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.tif', '.tiff']);

export interface ReturnOptions {
  readonly lock: string;
  readonly asset: string;
  readonly project?: string;
  readonly prompt?: string;
  readonly live?: boolean;
  readonly run?: RunCairn;
}

export interface ReturnResult {
  readonly asset: string;
  readonly lock: string;
  readonly graph: string;
  readonly file: string;
  readonly replay: 'match' | 'mismatch';
  readonly cairn: string;
}

/** The first output file that is a picture, else the first file. */
export function pickReturnFile(files: readonly string[]): string {
  const picture = files.find((file) => IMAGE_EXTENSIONS.has(path.extname(file).toLowerCase()));
  const picked = picture ?? files[0];
  if (!picked) throw new Error('cascade return: the lock produced no output file to return');
  return picked;
}

export function versionArgs(options: { asset: string; file: string; graph: string; lock: string; prompt?: string }): string[] {
  return [
    'assets', 'version', options.asset, '--file', options.file, '--graph', options.graph, '--lock', options.lock,
    ...(options.prompt ? ['--prompt', options.prompt] : []),
  ];
}

export async function returnLock(options: ReturnOptions): Promise<ReturnResult> {
  const { lock, root } = await readLock(options.project ?? process.cwd(), options.lock);
  const out = path.join(root, '.cascade-cache', 'return', lock.id);
  await fs.rm(out, { recursive: true, force: true });
  const replay: ReplayResult = await replayLock(root, lock, { out, live: options.live });
  const file = pickReturnFile(replay.files);
  const run = options.run ?? runCairn;
  const cairn = (await run(versionArgs({ asset: options.asset, file, graph: lock.graph.file, lock: lock.id, prompt: options.prompt }))).trim();
  return { asset: options.asset, lock: lock.id, graph: lock.graph.file, file, replay: replay.status, cairn };
}
