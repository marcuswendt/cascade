import type { RuntimeCacheStore } from "./types.js";

/**
 * `cascade.core.Cache`: the part that is pure graph arithmetic.
 *
 * A Cache node stores the value reaching it, keyed by everything upstream of it
 * (a Merkle key: each node's module, resolved props, seed and the keys of the
 * nodes feeding it, with the CONTENT of any file a prop or input names). On a
 * hit the runtime skips the upstream cone that nothing else reads, which is the
 * thing `cascade.core.Frozen` cannot do: Frozen is an exported snapshot with
 * no key, no store and no modes.
 *
 * Nothing here touches the disk. The host's `RuntimeCacheStore` hashes files and
 * holds the entries, so this stays portable.
 */

export const CACHE_MODULE = "cascade.core.Cache";

/**
 * Modules whose value is not a function of wires and props alone, so nothing
 * that reads them can be keyed.
 *
 * Uncacheable constructs, exactly: Feedback and Previous (a loop carries state
 * from step to step), anything inside a Feedback container, any node with a
 * trigger port (its values depend on when events arrive), and a node that is
 * remote-only or impure (decided by the runtime). A Subnet is NOT on this list:
 * its Input nodes are keyed by the key of the outer wire feeding them (or the
 * typed value on the subnet's unconnected input), its Output nodes by what
 * feeds them, and the Subnet itself by its wires plus its Outputs, so a node
 * inside a subnet is keyed by its module, props, seed and what feeds it.
 */
const UNSUPPORTED = new Set([
  "cascade.core.Feedback",
  "cascade.core.Previous",
]);

export interface CacheNodeView {
  readonly id: string;
  readonly moduleId: string;
  readonly props: Readonly<Record<string, unknown>>;
  /** Values typed in on unconnected inputs. */
  readonly inputs: Readonly<Record<string, unknown>>;
  readonly seed: number;
  /** What makes this node's values besides its props: a stamp of its code. Only set for automatic keys. */
  readonly code?: string;
  /** For a node with an optional gpu: how it draws here, and its version (`drawnOn.ts`). */
  readonly drawn?: string;
  /** Data wires into this node. */
  readonly sources: readonly { readonly input: string; readonly nodeId: string; readonly output: string }[];
  /** The node has a trigger port, is inside a container or is remote-only. */
  readonly stateful: boolean;
}

export interface CacheKeyInfo {
  readonly key: string;
  /** Every node upstream of the cache, itself excluded. */
  readonly cone: readonly string[];
  /** The nearest Cache nodes upstream, whose keys this one is built from. */
  readonly parents: readonly { readonly node: string; readonly key: string }[];
  /** Files whose content went into the key. */
  readonly files: readonly { readonly path: string; readonly hash: string }[];
  readonly modules: readonly string[];
  /** Set when the cone cannot be keyed; the cache then passes the value through. */
  readonly unsupported?: string;
}

export async function keyCaches(
  nodes: ReadonlyMap<string, CacheNodeView>,
  caches: readonly string[],
  store: Pick<RuntimeCacheStore, "digest" | "hashFile">,
): Promise<Map<string, CacheKeyInfo>> {
  const memo = new Map<string, { key: string; cone: Set<string>; files: Map<string, string>; modules: Set<string>; unsupported?: string }>();
  const visiting = new Set<string>();
  // One stat per path per planning pass, shared by every node that names it.
  const hashed = new Map<string, Promise<string | null>>();
  const hashOnce = (path: string): Promise<string | null> => {
    let known = hashed.get(path);
    if (!known) hashed.set(path, (known = store.hashFile(path)));
    return known;
  };

  async function leaves(value: unknown, files: Map<string, string>): Promise<unknown> {
    if (typeof value === "string") {
      if (value.length < 2 || value.length > 1024 || value.includes("\n")) return value;
      const hash = await hashOnce(value);
      if (hash === null) return value;
      files.set(value, hash);
      return { file: hash };
    }
    if (Array.isArray(value)) return Promise.all(value.map((item) => leaves(item, files)));
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      const names = Object.keys(value).sort();
      const items = await Promise.all(names.map((name) => leaves((value as Record<string, unknown>)[name], files)));
      names.forEach((name, index) => { out[name] = items[index]; });
      return out;
    }
    return value;
  }

  async function visit(id: string): Promise<NonNullable<ReturnType<typeof memo.get>>> {
    const known = memo.get(id);
    if (known) return known;
    const node = nodes.get(id);
    const entry = { key: "", cone: new Set<string>(), files: new Map<string, string>(), modules: new Set<string>(), unsupported: undefined as string | undefined };
    if (!node || visiting.has(id)) {
      entry.unsupported = node ? `a cycle through ${id}` : `unknown node ${id}`;
      return entry;
    }
    visiting.add(id);
    if (UNSUPPORTED.has(node.moduleId) || node.stateful)
      entry.unsupported = `${id} (${node.moduleId}) is a container boundary or has trigger ports`;
    const wires: unknown[] = [];
    for (const source of [...node.sources].sort((a, b) => (a.input + a.nodeId + a.output).localeCompare(b.input + b.nodeId + b.output))) {
      const upstream = await visit(source.nodeId);
      entry.unsupported ??= upstream.unsupported;
      entry.cone.add(source.nodeId);
      for (const member of upstream.cone) entry.cone.add(member);
      for (const [path, hash] of upstream.files) entry.files.set(path, hash);
      for (const module of upstream.modules) entry.modules.add(module);
      wires.push([source.input, upstream.key, source.output]);
    }
    entry.modules.add(node.moduleId);
    if (entry.unsupported) {
      // Nothing keys through this node: no hashing, no stat.
      visiting.delete(id);
      memo.set(id, entry);
      return entry;
    }
    const own = new Map<string, string>();
    // How a cache is used (mode, protect) is not part of what it holds.
    const props = node.moduleId === CACHE_MODULE ? {} : node.props;
    const body = { m: node.moduleId, p: await leaves(props, own), i: await leaves(node.inputs, own), s: node.seed, w: wires, ...(node.code === undefined ? {} : { c: node.code }), ...(node.drawn === undefined ? {} : { d: node.drawn }) };
    for (const [path, hash] of own) entry.files.set(path, hash);
    entry.key = (await store.digest(JSON.stringify(body))).slice(0, 16);
    visiting.delete(id);
    memo.set(id, entry);
    return entry;
  }

  const result = new Map<string, CacheKeyInfo>();
  for (const id of caches) {
    const entry = await visit(id);
    const parents: { node: string; key: string }[] = [];
    // Nearest upstream caches only: a cache behind another cache is that one's parent.
    const seen = new Set<string>();
    const walk = (nodeId: string): void => {
      for (const source of nodes.get(nodeId)?.sources ?? []) {
        if (seen.has(source.nodeId)) continue;
        seen.add(source.nodeId);
        if (nodes.get(source.nodeId)?.moduleId === CACHE_MODULE) {
          const upstream = memo.get(source.nodeId);
          if (upstream) parents.push({ node: source.nodeId, key: upstream.key });
        } else walk(source.nodeId);
      }
    };
    walk(id);
    result.set(id, {
      key: entry.key,
      cone: [...entry.cone],
      parents,
      files: [...entry.files].map(([path, hash]) => ({ path, hash })).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
      modules: [...entry.modules].sort(),
      ...(entry.unsupported ? { unsupported: entry.unsupported } : {}),
    });
  }
  return result;
}

/**
 * The nodes a set of cache hits makes unnecessary: everything upstream of a hit
 * that no node outside the hits' own cones still reads. A node shared with a
 * branch that must still cook stays, because skipping it would starve that
 * branch.
 */
export function exclusiveCone(
  hits: ReadonlyMap<string, CacheKeyInfo>,
  consumers: ReadonlyMap<string, readonly string[]>,
  inRun: ReadonlySet<string>,
): Set<string> {
  const cut = new Set<string>();
  for (const info of hits.values()) for (const id of info.cone) if (!hits.has(id) && inRun.has(id)) cut.add(id);
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of [...cut]) {
      const outside = (consumers.get(id) ?? []).some((consumer) => inRun.has(consumer) && !cut.has(consumer) && !hits.has(consumer));
      if (outside) {
        cut.delete(id);
        changed = true;
      }
    }
  }
  return cut;
}
