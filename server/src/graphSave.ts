/**
 * The one way a `.cascade` file is replaced. Studio's server and every CLI
 * writer come through here, so an edit that was reported saved is never
 * overwritten: a save names the revision it started from, and is refused when
 * the file is no longer that.
 *
 * Checking and replacing happen under a lock, or a second writer could pass
 * the check while the first was still renaming. The lock is SQLite's exclusive
 * lock on an empty `.<name>.lock` beside the file: the kernel drops it when its
 * owner dies, so there is no dead owner to detect and nothing to take over.
 */
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { digestHex } from './hash.js';
import { writeTargetOf } from './atomicWrite.js';

const LOCK_WAIT_MS = 10_000;
const SQLITE_BUSY = 5;

/** The identity of a graph file's exact text. */
export const revisionOf = (text: string): string => digestHex(text);

/** The file is not what the writer started from. Nothing was written. */
export class GraphConflictError extends Error {
  constructor(readonly file: string, message = `${file} changed on disk while it was being edited; nothing was written. Run the command again.`) {
    super(message);
    this.name = 'GraphConflictError';
  }
}

/**
 * Replace `file` with `text` if it is still at revision `base`; `base: null`
 * means "there is no such file yet". Validate before calling: that can take
 * seconds, and the lock is held only for the check and the rename.
 */
export async function saveGraphFile(file: string, text: string, { base }: { base: string | null }): Promise<{ revision: string }> {
  const target = writeTargetOf(file);
  for (const deadline = Date.now() + LOCK_WAIT_MS; ;) {
    if (underLock(target, () => replace(file, target, text, base))) return { revision: revisionOf(text) };
    if (Date.now() > deadline) throw new Error(`${file} is being saved by another process that has not finished; nothing was written. Try again.`);
    await sleep(5 + Math.random() * 15);
  }
}

function replace(file: string, target: string, text: string, base: string | null): void {
  const found = fs.lstatSync(target, { throwIfNoEntry: false });
  if (base === null ? found : !found || revisionOf(fs.readFileSync(target, 'utf8')) !== base) throw new GraphConflictError(file);
  // One fixed name, used only under the lock: what a killed writer left is replaced by the next save.
  const temporary = beside(target, 'saving');
  try {
    fs.rmSync(temporary, { force: true });
    fs.writeFileSync(temporary, text);
    if (found) fs.chmodSync(temporary, found.mode & 0o7777); // writeFile's own mode is cut by umask
    fs.renameSync(temporary, target);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

const beside = (target: string, suffix: string) => path.join(path.dirname(target), `.${path.basename(target)}.${suffix}`);

/**
 * Run `action` holding the lock, or return false when someone else has it.
 * Synchronous from open to close, so nothing in this process interleaves.
 * Never open the lock file with `fs`: closing any descriptor to it drops the
 * process's POSIX lock.
 */
function underLock(target: string, action: () => void): boolean {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const lock = beside(target, 'lock');
  const identity = () => {
    const stat = fs.statSync(lock, { bigint: true, throwIfNoEntry: false });
    return stat && `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
  };
  const before = identity();
  const database = new DatabaseSync(lock, { timeout: 0 });
  try {
    try {
      database.exec('PRAGMA journal_mode = MEMORY; BEGIN EXCLUSIVE'); // no -journal file beside the graph
    } catch (error) {
      if ((error as { errcode?: number }).errcode === SQLITE_BUSY) return false;
      throw error;
    }
    // The last holder removes the file, so this may be a lock on a file that is
    // gone while someone else locks its successor. Only the file at the path counts.
    // A file this open just created has nothing to compare with: go round again.
    if (before === undefined || before !== identity()) return false;
    try {
      action();
    } finally {
      fs.rmSync(lock, { force: true });
    }
    return true;
  } finally {
    database.close();
  }
}
