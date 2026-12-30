/**
 * Studio's half of `server/src/graphSave.ts`: loading a project's `.cascade`
 * file and saving it back without overwriting what an agent, the command line
 * or another window saved in between. A save names the revision it started
 * from; the server refuses it when the file is no longer that.
 */
import { documentFingerprint } from './graphDocumentWatch';

export interface ProjectGraph {
  json: any;
  /** Null when the server names none: a frozen export serves plain files. */
  revision: string | null;
}

export type SaveResult =
  | { status: 'saved'; warning?: string }
  /** The file is not what this document was loaded from, and nothing was written. `theirs` is null when it was deleted. */
  | { status: 'conflict'; theirs: ProjectGraph | null }
  /** `serialize` returned null: another document is open now. */
  | { status: 'skipped' };

const urlOf = (file: string) => `/api/graph/${encodeURIComponent(file)}`;

async function failure(response: Response): Promise<Error> {
  const text = await response.text();
  let message = text;
  try { message = JSON.parse(text).error ?? text; } catch { /* not JSON: show it as it came */ }
  return Object.assign(new Error(message || `HTTP ${response.status}`), { status: response.status });
}

export async function readProjectGraph(file: string): Promise<ProjectGraph> {
  const response = await fetch(urlOf(file), { cache: 'no-store' });
  if (!response.ok) throw await failure(response);
  return { json: await response.json(), revision: response.headers.get('X-Cascade-Revision') };
}

/** No base revision means "create": the server answers 409 when the file exists. */
const put = (file: string, body: string, base: string | null) => fetch(urlOf(file), {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json', ...(base ? { 'X-Cascade-Base-Revision': base } : {}) },
  body,
});

/**
 * Where a conflicting version is kept: beside the original, named by local
 * time. `resolveDefaultGraph` in server/src/project.ts knows this pattern, so
 * a copy never becomes the graph a project opens with.
 */
export function copyNameOf(file: string, date: Date, n = 1): string {
  const two = (value: number) => String(value).padStart(2, '0');
  const day = `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}`;
  const time = `${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
  return `${file.replace(/\.cascade$/, '')}.copy-${day}-${time}${n > 1 ? `-${n}` : ''}.cascade`;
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
 * One loaded document and the revision it stands on. Opening a file, even the
 * same one again, makes a new object, so the answer to a save that is still
 * under way can only update the document that sent it.
 */
export class ProjectGraphDocument {
  private queue: Promise<unknown> = Promise.resolve();
  private begun = 0;
  private finished = 0;

  constructor(readonly file: string, public revision: string | null) {}

  get saving(): boolean { return this.begun > this.finished; }

  /**
   * Saves run one at a time, each from the revision the one before it left.
   * `serialize` is called when this save's turn starts, so it sees the graph
   * as it is then. Throws when the server could not save.
   */
  save(serialize: () => string | null): Promise<SaveResult> {
    this.begun++;
    const turn = this.queue.then(() => this.saveNow(serialize)).finally(() => { this.finished++; });
    this.queue = turn.catch(() => {});
    return turn;
  }

  private async saveNow(serialize: () => string | null): Promise<SaveResult> {
    const body = serialize();
    if (body === null) return { status: 'skipped' };
    const response = await put(this.file, body, this.revision);
    if (response.ok) {
      const { revision, warning } = await response.json();
      this.revision = revision;
      return { status: 'saved', ...(warning ? { warning } : {}) };
    }
    if (response.status !== 409) throw await failure(response);
    const theirs = await readProjectGraph(this.file).catch((error) => {
      if (error.status === 404) return null;
      throw error;
    });
    // An earlier save arrived but its answer was lost: the file already holds this graph.
    if (theirs && documentFingerprint(theirs.json) === documentFingerprint(JSON.parse(body))) {
      this.revision = theirs.revision;
      return { status: 'saved' };
    }
    return { status: 'conflict', theirs };
  }

  /** What is on disk when it is not what this document stands on; null when it is, as after Studio's own save. */
  async readChange(): Promise<ProjectGraph | null> {
    for (;;) {
      await this.queue;
      const { begun, revision } = this;
      const found = await readProjectGraph(this.file);
      if (begun !== this.begun || revision !== this.revision) continue;
      return found.revision !== null && found.revision === revision ? null : found;
    }
  }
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
