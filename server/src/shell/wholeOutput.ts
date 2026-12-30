/**
 * `ShellRunOptions.output`: a command writes to a temporary file beside its
 * output, which takes the output's place only when the command exits 0. A
 * stopped or failed encode leaves the old film as it was.
 *
 * It widens nothing. The rename only reaches a path the command was itself
 * given to write, inside the project, through links to the real file. Anything
 * a rename would treat differently from the command's own write (a
 * write-protected file, a device, a path outside the project, a file that is
 * also an input) runs as given, as without the option.
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface StagedOutput {
  readonly args: string[];
  /** How to stop the command, for when this process is stopped under it. */
  onStop(kill: () => void): void;
  /** Put the finished file in place. A command that wrote nothing changes nothing. */
  commit(): void;
  /** Remove what is left of the temporary file; always called last. */
  close(): void;
}

export function stageOutput(root: string, cwd: string, args: string[], output: string): StagedOutput | null {
  const at = args.indexOf(output);
  if (at < 0 || args.includes(output, at + 1)) return null;
  const found = writable(root, path.resolve(cwd, output));
  if (!found) return null;
  // The extension stays last: ffmpeg reads the format from it.
  const temporary = path.join(path.dirname(found.target), `.partial-${randomBytes(8).toString('hex')}${path.extname(output)}`);
  let kill = () => {};
  const stop = () => { kill(); fs.rmSync(temporary, { force: true }); };
  watch(stop);
  return {
    args: args.map((arg, index) => (index === at ? temporary : arg)),
    onStop: (how) => { kill = how; },
    commit() {
      if (!fs.existsSync(temporary)) return;
      if (found.mode !== undefined) fs.chmodSync(temporary, found.mode);
      fs.renameSync(temporary, found.target);
    },
    close() {
      unwatch(stop);
      fs.rmSync(temporary, { force: true });
    },
  };
}

/** The real file behind a path, when it is a file inside the project that this process may replace. */
function writable(root: string, named: string): { target: string; mode?: number } | null {
  try {
    const exists = fs.lstatSync(named, { throwIfNoEntry: false });
    const target = exists ? fs.realpathSync(named) : path.join(fs.realpathSync(path.dirname(named)), path.basename(named));
    const relative = path.relative(fs.realpathSync(root), target);
    if (relative.startsWith('..') || path.isAbsolute(relative)) return null;
    fs.accessSync(path.dirname(target), fs.constants.W_OK);
    if (!exists) return { target };
    fs.accessSync(target, fs.constants.W_OK);
    const stat = fs.statSync(target);
    return stat.isFile() ? { target, mode: stat.mode & 0o777 } : null;
  } catch {
    return null;
  }
}

// Commands run in their own process group, so Ctrl-C on `cascade run` never
// reaches ffmpeg: while one is staged, this process stops it and cleans up.
const live = new Set<() => void>();
const stopAll = () => { for (const stop of live) stop(); };
const SIGNALS = ['SIGINT', 'SIGTERM'] as const;
const onSignal = (signal: NodeJS.Signals) => {
  // A host with its own handler (Studio) shuts down in its own order; `exit` cleans up then.
  if (process.listenerCount(signal) > 1) return;
  stopAll();
  process.off(signal, onSignal);
  process.kill(process.pid, signal);
};

function watch(stop: () => void): void {
  if (live.size === 0) {
    process.on('exit', stopAll);
    for (const signal of SIGNALS) process.on(signal, onSignal);
  }
  live.add(stop);
}

function unwatch(stop: () => void): void {
  live.delete(stop);
  if (live.size > 0) return;
  process.off('exit', stopAll);
  for (const signal of SIGNALS) process.off(signal, onSignal);
}
