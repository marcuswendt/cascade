import { get, readonly, writable } from 'svelte/store';

/**
 * The newest canvas edit that is not saved, or null. The canvas records its own
 * undo steps, so without this a dragged node did not count as unsaved and an
 * outside change to the file reloaded over it.
 */
const newest = writable<object | null>(null);
export const canvasEdit = readonly(newest);

/** The graph as it is now is what is on disk. */
export const canvasSaved = (): void => newest.set(null);

/** Note an edit; call the result if it turns out not to be one. A save or a later edit in between stands. */
export function noteCanvasEdit(): () => void {
  const before = get(newest);
  const mine = {};
  newest.set(mine);
  return () => { if (get(newest) === mine) newest.set(before); };
}
