/** Saved-version order and deletion as pure edits; the local adapter persists the results. */
import type { EditorVersionInfo } from '../../packages/contracts/src/index.js';

/** Versions in the user's `order`, then the ones it does not name, newest first. `saved` is oldest first. */
export function orderVersions<T extends EditorVersionInfo>(saved: readonly T[], order: readonly string[]): T[] {
  const byId = new Map(saved.map(version => [version.id, version]));
  const placed = order.flatMap(id => byId.get(id) ?? []);
  const named = new Set(order);
  return [...placed, ...saved.filter(version => !named.has(version.id)).reverse()];
}

/** `ids` with `id` at `index`, held inside the list. */
export function moveId(ids: readonly string[], id: string, index: number): string[] {
  const rest = ids.filter(other => other !== id);
  const at = Math.min(rest.length, Math.max(0, index));
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}

/**
 * The versions without `id`. Its children take its parent (none, when it was a
 * root), so the tree stays connected. They keep their own line, and a line is
 * only a field of its versions, so deleting the last one on it deletes the line.
 */
export function withoutVersion<T extends EditorVersionInfo>(versions: readonly T[], id: string): T[] {
  const parent = versions.find(version => version.id === id)?.parent;
  return versions
    .filter(version => version.id !== id)
    .map(version => (version.parent === id ? { ...version, parent } : version));
}
