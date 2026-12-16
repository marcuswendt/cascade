import type { Node } from './Node.js';

/**
 * Prop values a cook uses in place of the stored ones, for a preview only.
 *
 * Kept beside the node rather than in it: the document, undo, the Inspector
 * and expressions all keep reading the real value, so a substitute can never be
 * saved or undone into. The caller marks the node dirty; nothing cooks here.
 */
const overrides = new WeakMap<Node, Map<string, unknown>>();

const releases = new Set<() => void>();
let holds = 0;

/** Register what puts a preview's substitutes back (and marks its node dirty). Returns its removal. */
export function onNeedStoredProps(release: () => void): () => void {
  releases.add(release);
  return () => { releases.delete(release); };
}

/** Put every substitute back, for a save. */
export function restoreStoredProps(): void {
  for (const release of [...releases]) release();
}

/** Run something whose cooks are kept, such as an export: substitutes are put back first and refused until it ends. */
export async function withStoredProps<T>(run: () => Promise<T>): Promise<T> {
  holds += 1;
  try {
    restoreStoredProps();
    return await run();
  } finally { holds -= 1; }
}

/** Set one substitute, or clear it with `undefined`. True when that changes what the next cook reads. */
export function setCookOverride(node: Node, name: string, value: unknown): boolean {
  if (holds && value !== undefined) return false;
  const current = overrides.get(node);
  if (value === undefined) {
    const had = current?.delete(name) ?? false;
    if (current?.size === 0) overrides.delete(node);
    return had;
  }
  if (current?.has(name) && Object.is(current.get(name), value)) return false;
  if (current) current.set(name, value);
  else overrides.set(node, new Map([[name, value]]));
  return true;
}

/** The substitutes on a node as `name=value` text, or '' with none: what tells a cook at another size from the last. */
export function cookOverrideKey(node: Node): string {
  return [...(overrides.get(node) ?? [])].map(([name, value]) => `${name}=${String(value)}`).join(',');
}

/** The props a cook reads: every parameter's value, with the substitutes on top. */
export function cookedProps(node: Node): Record<string, unknown> {
  const props = Object.fromEntries(node.parameters.map(parameter => [parameter.name, parameter.value]));
  for (const [name, value] of overrides.get(node) ?? []) if (name in props) props[name] = value;
  return props;
}
