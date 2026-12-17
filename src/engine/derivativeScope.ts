/**
 * Studio's derivative mode: `?derivative=<id>` on the app URL opens a brand
 * derivative (server/src/derivatives.ts) as its own variation. Every node
 * request carries the id so the server resolves `project.<name>` from the
 * derivative's `nodes/` first.
 */

/** The derivative id the app was opened with, or null. */
export function currentDerivative(search: string = typeof location === 'undefined' ? '' : location.search): string | null {
  const value = new URLSearchParams(search).get('derivative')?.trim();
  return value ? value : null;
}

/** `url` (an `/api/nodes…` path) with `derivative=<id>` added when the app has one. */
export function withDerivative(url: string, derivative: string | null = currentDerivative()): string {
  if (!derivative) return url;
  return `${url}${url.includes('?') ? '&' : '?'}derivative=${encodeURIComponent(derivative)}`;
}
