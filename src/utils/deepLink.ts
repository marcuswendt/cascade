/**
 * Studio deep links: `/?graph=<file>&node=<id>&frame=<n>`.
 *
 * Pure on purpose: `cascade open` builds the URL and Studio parses it, and both
 * go through this file so they cannot drift. `node` is a node id, or a subnet
 * path (`/subnet1/blur2`) when the node sits inside a subnet. `lock` is a lock id:
 * `cascade open --lock` reads the lock and puts its node in `node`, so Studio
 * only carries `lock`. `derivative` is a brand derivative id: `cascade open` adds it for
 * a graph inside a derivative folder, and Studio resolves nodes from its `nodes/` first
 * (src/engine/derivativeScope.ts reads it).
 */

export interface DeepLink {
  readonly graph?: string;
  readonly node?: string;
  readonly frame?: number;
  readonly lock?: string;
  readonly derivative?: string;
}

/** Read the deep-link params from a query string. Bad values are dropped, not thrown. */
export function parseDeepLink(search: string): DeepLink {
  const params = new URLSearchParams(search);
  const text = (key: string): string | undefined => {
    const value = params.get(key);
    return value && value.trim() ? value.trim() : undefined;
  };
  const graph = text('graph');
  const node = text('node');
  const lock = text('lock');
  const derivative = text('derivative');
  const rawFrame = text('frame');
  const frame = rawFrame !== undefined && Number.isFinite(Number(rawFrame)) ? Number(rawFrame) : undefined;
  return {
    ...(graph !== undefined ? { graph } : {}),
    ...(node !== undefined ? { node } : {}),
    ...(frame !== undefined ? { frame } : {}),
    ...(lock !== undefined ? { lock } : {}),
    ...(derivative !== undefined ? { derivative } : {}),
  };
}

/** The URL `cascade open` prints: the base, the graph file, and the optional derivative, node, frame and lock. */
export function buildDeepLinkUrl(base: string, link: DeepLink & { readonly graph: string }): string {
  const parts = [`graph=${encodeURIComponent(link.graph)}`];
  if (link.derivative) parts.push(`derivative=${encodeURIComponent(link.derivative)}`);
  if (link.node) parts.push(`node=${encodeURIComponent(link.node)}`);
  if (link.frame !== undefined) {
    if (!Number.isFinite(link.frame)) throw new Error(`--frame must be a number, got ${link.frame}`);
    parts.push(`frame=${encodeURIComponent(String(link.frame))}`);
  }
  if (link.lock) parts.push(`lock=${encodeURIComponent(link.lock)}`);
  return `${base}/?${parts.join('&')}`;
}

/** Whether a frame sits inside the timeline range (inclusive). */
export function frameInRange(frame: number, start: number, end: number): boolean {
  return Number.isFinite(frame) && frame >= start && frame <= end;
}
