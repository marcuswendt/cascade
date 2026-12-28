/** The clip project the video-*.test.ts files cook, with ffmpeg and ffprobe logged (spawnLog.ts). */
import { describe } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cookNode } from '@/cli/locks/cook';
import { wrapCommand } from './spawnLog';

const which = (name: string): string | null => {
  try { return execFileSync('which', [name], { encoding: 'utf8' }).trim() || null; } catch { return null; }
};
export const ffmpeg = which('ffmpeg');
export const ffprobe = which('ffprobe');
export const withVideo = ffmpeg && ffprobe ? describe : describe.skip;

export const roots: string[] = [];
/** For each file's afterEach. */
export function removeRoots() { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); }

/** A project whose ffmpeg and ffprobe log themselves; `extra` is more of cascade.json. */
export function project(extra: Record<string, unknown> = {}, seconds = 6) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-vmedia-')));
  roots.push(root);
  const spyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-vspy-'));
  roots.push(spyDir);
  fs.writeFileSync(path.join(root, 'cascade.json'), JSON.stringify({
    name: 'vmedia', libraries: ['video', 'audio'], writes: ['out'],
    commands: { ffmpeg: wrapCommand(spyDir, 'ffmpeg', ffmpeg!), ffprobe: wrapCommand(spyDir, 'ffprobe', ffprobe!) },
    ...extra,
  }));
  // Picture with a tone: a clip's audio has to survive every edit.
  execFileSync(ffmpeg!, [
    '-nostdin', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc=size=160x120:rate=10`, '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000',
    '-t', String(seconds), '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-c:a', 'aac', path.join(root, 'a.mp4'),
  ]);
  return { root, spyDir, file: path.join(root, 'index.cascade') };
}

export type Doc = { nodes: any[]; connections: any[] };
export async function cook(fixture: { file: string }, document: Doc, node: string) {
  const full = { version: '0.2', ...document };
  fs.writeFileSync(fixture.file, JSON.stringify(full));
  return cookNode(fixture.file, full, node);
}
