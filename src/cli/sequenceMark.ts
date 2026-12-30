/**
 * `<out>/<node>.partial` beside `<out>/<node>.<frame>.<ext>`: written before a
 * sequence's first frame, removed only when a run covering its range finishes.
 * A stopped or failed run, however it ended, leaves it behind, so a folder of
 * new and old frames is not taken for a finished sequence.
 */
import fs from 'node:fs/promises';
import { writeFileAtomic } from '../../server/src/atomicWrite.js';
import type { FrameSpec } from './frames.js';

const markerFor = (frameFile: string) => frameFile.replace(/\.\d+\.[^./]+$/, '.partial');

/** For anything that lists a folder of frames. */
export const isPartialMark = (name: string) => name.endsWith('.partial');

async function recorded(marker: string): Promise<FrameSpec | null> {
  try { return JSON.parse(await fs.readFile(marker, 'utf8')); } catch { return null; }
}

/** Written whole: render workers mark the same sequence at once, and each reads what an earlier run left. */
export async function markPartial(frameFile: string, { start, end, step = 1 }: FrameSpec): Promise<void> {
  const marker = markerFor(frameFile);
  const before = await recorded(marker) ?? { start, end, step };
  await writeFileAtomic(marker, `${JSON.stringify({
    start: Math.min(start, before.start),
    end: Math.max(end, before.end),
    step: before.start === start && before.step === step ? step : 1,
  })}\n`);
}

/** Keeps a marker whose earlier, stopped range this run did not cover. */
export async function clearPartial(frameFiles: readonly string[], { start, end, step = 1 }: FrameSpec): Promise<void> {
  for (const marker of new Set(frameFiles.map(markerFor))) {
    const range = await recorded(marker);
    if (!range || range.start < start || range.end > end) continue;
    if (step === 1 || (step === range.step && start === range.start)) await fs.rm(marker, { force: true });
  }
}
