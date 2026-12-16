/**
 * The published values a Studio graph was loaded with: what a scripted
 * button's `reset` returns to (editorButtons.ts). Undo, redo and a scene build
 * a new Graph from a snapshot, so the new one inherits the values; opening a
 * document starts afresh. No imports, as App.svelte loads it on every page.
 */
type Source = {
  readonly editor?: { readonly parameters?: readonly { readonly id: string; readonly node: string; readonly prop: string }[] };
  getNode(id: string): { readonly parameters: readonly { readonly name: string; readonly value?: unknown }[] } | null | undefined;
};

const loaded = new WeakMap<object, Record<string, unknown>>();
const copy = (value: unknown) => (value === undefined ? value : JSON.parse(JSON.stringify(value)) as unknown);

/** `next` replaces `previous`; `fresh` when it was opened rather than restored from history. */
export function graphReplaced(previous: Source | undefined, next: Source, fresh: boolean): void {
  const kept = previous && !fresh ? loaded.get(previous) : undefined;
  loaded.set(next, kept ?? {});
  if (!kept) loadedValues(next);
}

/** The loaded values by published id. A parameter published after loading counts from when it is first read here. */
export function loadedValues(graph: Source): Readonly<Record<string, unknown>> {
  let values = loaded.get(graph);
  if (!values) loaded.set(graph, values = {});
  for (const parameter of graph.editor?.parameters ?? []) {
    if (parameter.id in values) continue;
    const value = graph.getNode(parameter.node)?.parameters.find(candidate => candidate.name === parameter.prop)?.value;
    if (value !== undefined) values[parameter.id] = copy(value);
  }
  return values;
}
