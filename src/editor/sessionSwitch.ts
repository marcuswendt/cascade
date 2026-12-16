/**
 * The page side of the cross-origin switch: leaving with a session and
 * arriving with one (src/editor/sessionHandover.ts does the rest). App.svelte
 * imports it on demand, so it costs nothing on first paint.
 */
import { get } from 'svelte/store';
import type { CascadeDocument } from '../../packages/contracts/src/index.js';
import type { FrozenStudioManifest } from '../cli/studioExport';
import { editorActive } from './editorMode';
import { buildSession, cameraRows, planSession, sendSession, studioTarget, studioUrlFor, takeSession, undoDocuments, withCameras, withSession, withoutSession } from './sessionHandover';
import { pastDocuments, seedHistory } from './stores/historyStore';
import { applySceneInStudio } from './studioScenes';
import { bookmarkScope, bookmarksRevision, loadBookmarks, saveBookmarks, viewKey } from './viewport/viewMemory';

export { probeStudio } from './sessionHandover';

export const exportStudioUrl = (manifest: FrozenStudioManifest) => studioUrlFor(manifest, manifest.graph.document as Parameters<typeof studioUrlFor>[1]);

const RETURN_TO = 'cascade.session.returnTo';

const bookmarkKey = (node: string) => viewKey(bookmarkScope(), node, 'camera');

/** Hand this page's session over and go: to the Studio at `studio`, or from a Studio back to the editor page `back`. */
export async function leaveWithSession(json: unknown, file: string, to: { studio: string } | { back: string }): Promise<void> {
  try {
    const document = json as Parameters<typeof cameraRows>[0];
    const active = get(editorActive);
    const snapshot = buildSession({
      document, file, history: pastDocuments(), preset: active.preset, storedVersion: active.version,
      cameras: cameraRows(document, node => loadBookmarks(bookmarkKey(node))),
      ...('studio' in to ? { returnTo: window.location.href } : {}),
    });
    const id = await sendSession('studio' in to ? to.studio : '', snapshot);
    window.location.assign('studio' in to ? studioTarget(to.studio, file, id) : withSession(to.back, id));
  } catch (error) {
    alert(`Could not hand the session over: ${(error as Error).message}`);
  }
}

/**
 * Take session `id` from the Studio server at `base` (null: the export names
 * none) and apply it through `replace`. Resolves to the Back to Editor page, if any.
 */
export async function arriveWithSession(id: string, base: string | null, json: unknown, replace: (document: CascadeDocument) => Promise<void>): Promise<string | null> {
  history.replaceState(history.state, '', withoutSession(window.location.href));
  try {
    if (base === null) throw new Error('this export names no Studio to take it from');
    const snapshot = await takeSession(base, id);
    const document = json as CascadeDocument;
    const plan = planSession(document, snapshot);
    if (plan.refused) { alert(plan.refused); return sessionStorage.getItem(RETURN_TO); }
    const applied = await applySceneInStudio(document, snapshot.scene);
    const next = withCameras(applied.document, snapshot.cameras ?? []);
    await replace(next);
    if (plan.keepUndo) seedHistory(undoDocuments(next, snapshot.undo));
    for (const { node, bookmarks } of snapshot.cameras ?? [])
      if (bookmarks) saveBookmarks(bookmarkKey(node), { slots: [...bookmarks.slots], locked: bookmarks.locked });
    bookmarksRevision.update(n => n + 1);
    editorActive.set({ preset: snapshot.preset, version: snapshot.storedVersion });
    const notes = [...plan.warnings, ...applied.warnings];
    if (notes.length) alert(`Session opened with notes:\n\n${notes.join('\n')}`);
    if (snapshot.returnTo) sessionStorage.setItem(RETURN_TO, snapshot.returnTo);
  } catch (error) {
    alert(`The session could not be opened: ${(error as Error).message}`);
  }
  return sessionStorage.getItem(RETURN_TO);
}
