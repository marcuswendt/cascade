/** What the conflict dialog's choices do. Loaded with the dialog, not on first paint. */
import { documentFingerprint } from './graphDocumentWatch';
import { failure, put, readProjectGraph, type ProjectGraph } from './projectGraphApi';

/**
 * Where a conflicting version is kept: beside the original, named by local
 * time. `resolveDefaultGraph` in server/src/project.ts knows this pattern, so
 * a copy never becomes the graph a project opens with.
 */
export function copyNameOf(file: string, date: Date): string {
  const two = (value: number) => String(value).padStart(2, '0');
  const day = `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}`;
  const time = `${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
  return `${file.replace(/\.cascade$/, '')}.copy-${day}-${time}.cascade`;
}

/** Saves `body` as a new file, `<name>-2` and so on when the name is taken. Never overwrites. */
export async function saveProjectGraphCopy(name: string, body: string): Promise<{ file: string; revision: string }> {
  for (let n = 1; n < 100; n++) {
    const file = n === 1 ? name : name.replace(/\.cascade$/, `-${n}.cascade`);
    const response = await put(file, body, null);
    if (response.ok) return { file, revision: (await response.json()).revision };
    if (response.status !== 409) throw await failure(response);
  }
  throw new Error(`${name} and 98 names like it are taken`);
}

/**
 * The "Take theirs" choice: keep mine as a copy first, then load what is on
 * disk. `load` replaces the open graph unless `unchanged()` is false by the
 * time it is ready, and says whether it did. Throws, with nothing changed,
 * when the copy could not be saved.
 */
export async function takeTheirs(
  file: string,
  copyName: string,
  serialize: () => string | null,
  load: (theirs: ProjectGraph, unchanged: () => boolean) => Promise<boolean>,
): Promise<{ copy: string; problem?: string }> {
  const mine = serialize();
  if (mine === null) throw new Error('Another graph is open now.');
  const copy = (await saveProjectGraphCopy(copyName, mine)).file;
  const fingerprint = documentFingerprint(JSON.parse(mine));
  const unchanged = () => {
    const now = serialize();
    return now !== null && documentFingerprint(JSON.parse(now)) === fingerprint;
  };
  try {
    if (await load(await readProjectGraph(file), unchanged)) return { copy };
    return { copy, problem: 'You changed the graph in the meantime, so it was left open and unsaved.' };
  } catch (error) {
    return { copy, problem: `${file} could not be opened, so your graph was left open and unsaved: ${(error as Error).message}` };
  }
}
