import fs from 'node:fs';
import path from 'node:path';

/**
 * A command that records itself: a shell wrapper that appends `S <name>`, then
 * `A <name> <arguments>`, when it starts and `E <name>` when it ends to one
 * shared log, then runs the real tool. Point cascade.json `commands` at the
 * wrapper and the log is the true process count, the most that ran at once and
 * the arguments, not a mock of any of them.
 */
export function wrapCommand(dir: string, name: string, real: string, ...prefix: string[]): string {
  const log = spawnLogPath(dir);
  const command = path.join(dir, `${name}-spy`);
  fs.writeFileSync(command, `#!/bin/sh\necho "S ${name}" >> "${log}"\necho "A ${name} $*" >> "${log}"\n"${real}" ${prefix.map((part) => `"${part}"`).join(' ')} "$@"\ncode=$?\necho "E ${name}" >> "${log}"\nexit $code\n`, { mode: 0o755 });
  return command;
}

export const spawnLogPath = (dir: string): string => path.join(dir, 'spawn.log');

export interface SpawnStats { readonly started: number; readonly maxConcurrent: number }

const lines = (dir: string): string[] => {
  const log = spawnLogPath(dir);
  return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
};

/** Starts and the most running together, for one tool (`ffmpeg`) or all of them. */
export function readSpawns(dir: string, name?: string): SpawnStats {
  let running = 0;
  let max = 0;
  let started = 0;
  for (const line of lines(dir)) {
    const [kind, tool] = line.split(' ');
    if (name && tool !== name) continue;
    if (kind === 'S') { started += 1; running += 1; max = Math.max(max, running); } else if (kind === 'E') running -= 1;
  }
  return { started, maxConcurrent: max };
}

/** The arguments of every start of a tool, one string each. */
export const readArgs = (dir: string, name: string): string[] => lines(dir).filter((line) => line.startsWith(`A ${name} `)).map((line) => line.slice(`A ${name} `.length));

export const resetSpawns = (dir: string): void => { fs.rmSync(spawnLogPath(dir), { force: true }); };
