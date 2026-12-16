/** The Editor panel's collapsible headings as plain data: which are open and how many rows each holds. */
import type { PublishedParameter } from '../../packages/contracts/src/index.js';

/** Open or closed by group key (`Light`, `Light/Fog`); only what someone toggled. */
export type GroupState = Readonly<Record<string, boolean>>;

const storeKey = (editorId: string) => `cascade:editor-groups:${editorId}`;

/** Storage may be missing or hold anything; the panel then starts from the declaration. */
export function readGroupState(editorId: string): GroupState {
  try {
    const value = JSON.parse(localStorage.getItem(storeKey(editorId)) ?? '{}');
    return Object.fromEntries(Object.entries(value ?? {}).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'));
  } catch { return {}; }
}

export function writeGroupState(editorId: string, state: GroupState): void {
  try { localStorage.setItem(storeKey(editorId), JSON.stringify(state)); } catch { /* kept until the panel closes */ }
}

/** `within`: the heading keys a row sits under, outermost first, for a folder switch or `disabledWhen` that greys them out. */
export type PanelEntry<R> =
  | { readonly kind: 'heading'; readonly key: string; readonly name: string; readonly sub: boolean; readonly count: number; readonly open: boolean }
  | { readonly kind: 'row'; readonly key: string; readonly row: R; readonly within: readonly string[] }
  | { readonly kind: 'line'; readonly key: string; readonly name: string; readonly rows: readonly R[]; readonly within: readonly string[] };

/**
 * The panel top to bottom: a group's own rows, then its subgroups in first-use
 * order. A closed heading keeps its count and drops its rows. Rows of one list
 * that share a `row` name become one line where the first of them stands.
 */
export function panelEntries<R extends { readonly published: PublishedParameter }>(
  groups: readonly { readonly name: string; readonly rows: readonly R[] }[],
  state: GroupState,
  collapsed: readonly string[] | undefined,
): PanelEntry<R>[] {
  const heading = (key: string, name: string, sub: boolean, rows: readonly R[], inside: () => PanelEntry<R>[]): PanelEntry<R>[] => {
    const open = state[key] ?? !(Array.isArray(collapsed) && collapsed.includes(key));
    return [{ kind: 'heading', key, name, sub, count: rows.length, open }, ...(open ? inside() : [])];
  };
  const list = (rows: readonly R[], within: readonly string[]) => rows.flatMap((row): PanelEntry<R>[] => {
    const name = row.published.row;
    const line = name ? rows.filter(other => other.published.row === name) : [];
    if (line.length < 2) return [{ kind: 'row', key: `row:${row.published.id}`, row, within }];
    return line[0] === row ? [{ kind: 'line', key: `line:${within.join('/')}/${name}`, name: name!, rows: line, within }] : [];
  });
  return groups.flatMap(({ name, rows }) => !name ? list(rows, []) : heading(name, name, false, rows, () => [
    ...list(rows.filter(row => !row.published.subgroup), [name]),
    ...[...new Set(rows.flatMap(row => row.published.subgroup || []))].flatMap(sub => {
      const inside = rows.filter(row => row.published.subgroup === sub);
      return heading(`${name}/${sub}`, sub, true, inside, () => list(inside, [name, `${name}/${sub}`]));
    }),
  ]));
}

/** Select choices by `group`, each group where its first choice stands; an ungrouped choice stays on its own. */
export function choiceGroups<C extends { readonly group?: string }>(choices: readonly C[]): { group: string; choices: C[] }[] {
  const out: { group: string; choices: C[] }[] = [];
  for (const choice of choices) {
    const found = choice.group ? out.find(item => item.group === choice.group) : undefined;
    if (found) found.choices.push(choice);
    else out.push({ group: choice.group ?? '', choices: [choice] });
  }
  return out;
}
