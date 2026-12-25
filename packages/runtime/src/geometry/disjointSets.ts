/** Elements joined into sets. Each set is named by its lowest element. */
export interface DisjointSets {
  readonly find: (element: number) => number;
  readonly join: (a: number, b: number) => void;
}

export function disjointSets(count: number): DisjointSets {
  const parent = Int32Array.from({ length: count }, (_, element) => element);
  const find = (element: number): number => {
    let root = element;
    while (parent[root] !== root) root = parent[root]!;
    let walker = element;
    while (parent[walker] !== root) {
      const next = parent[walker]!;
      parent[walker] = root;
      walker = next;
    }
    return root;
  };
  const join = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };
  return { find, join };
}
