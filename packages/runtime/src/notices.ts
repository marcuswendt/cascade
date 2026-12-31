/**
 * What a node said with `context.warn`: the run went on, but the result is not
 * all it was asked for. A notice belongs to the result, so it is told again when
 * the result is used again, from memory or from the cache.
 */
export interface NodeNotice {
  /** The node that said it, which may be behind the one that holds it. */
  readonly node: string;
  readonly message: string;
}

/** The code of a notice's `diagnostic` event; its `path` is the node. */
export const NOTICE_CODE = "node/notice";

/** Adds the notices `to` does not have yet. */
export function addNotices(to: NodeNotice[], more: readonly NodeNotice[]): void {
  for (const { node, message } of more)
    if (!to.some((one) => one.node === node && one.message === message)) to.push({ node, message });
}

/** The notices in a cache entry's manifest; none in an entry from before they were kept. */
export function storedNotices(manifest: Readonly<Record<string, unknown>>): NodeNotice[] {
  if (!Array.isArray(manifest.notices)) return [];
  return manifest.notices.filter((one): one is NodeNotice => typeof one?.node === "string" && typeof one.message === "string");
}
