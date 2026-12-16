/**
 * `inherits` on live nodes: which rows are blank, what they show instead and
 * what a revert writes. The contract's `editorRows.ts` says what blank means;
 * this adds what only a live graph knows. An expression or a keyed channel
 * drives its prop, so its value is never blank, whatever it comes to.
 */
import { normalizeType } from '@/types/coreTypes';
import { effectiveValues, inheritanceOf, isBlank } from '../../packages/contracts/src/index.js';
import type { EditorDeclaration, JsonValue, PublishedParameter } from '../../packages/contracts/src/index.js';

type DrivenProp = { expression?: string; channel?: { keys?: readonly unknown[] } };
type LiveNode = {
  parameters: readonly { name: string; dataType?: string; options?: { label?: string } }[];
  props?: Record<string, DrivenProp | undefined>;
};
type Source = { getNode(id: string): unknown } | null | undefined;
type Values = Readonly<Record<string, unknown>>;

/** How one `inherits` row is drawn. */
export interface RowInheritance {
  /** The parameter it inherits from, as `sourceLabel` names it. */
  readonly from: string;
  readonly blank: boolean;
  /** What applies now: the inherited value while blank, else its own. */
  readonly value: unknown;
  /** What a revert writes; undefined when there is nothing to revert, or no blank the prop can hold. */
  readonly revert?: JsonValue;
}

/** Whether an expression or a key decides this prop, rather than its stored value. */
export function isDriven(prop: DrivenProp | null | undefined): boolean {
  return Boolean(prop?.expression) || (prop?.channel?.keys?.length ?? 0) > 0;
}

const nodeOf = (graph: Source, published: PublishedParameter) => graph?.getNode(published.node) as LiveNode | null | undefined;
const driven = (graph: Source, published: PublishedParameter) => isDriven(nodeOf(graph, published)?.props?.[published.prop]);

/** `values` (by published id) with every blank replaced by what it inherits: what rows show and `visibleWhen` reads. */
export function liveEffectiveValues(graph: Source, editor: EditorDeclaration | undefined, values: Values): Record<string, unknown> {
  return effectiveValues((editor?.parameters ?? []).map(published => (
    published.inherits && driven(graph, published) ? { ...published, inherits: undefined } : published)), values);
}

/** The value a revert writes: the declared blank, else the empty value this type can hold. */
function blankFor(declared: JsonValue, dataType: string | undefined): JsonValue | undefined {
  if (declared !== null) return declared;
  const type = normalizeType(dataType ?? 'any');
  if (type === 'string') return '';
  return type === 'any' ? null : undefined;
}

/** How a row names the parameter it inherits from: its label, and its group where that is not the row's own. */
export function sourceLabel(source: PublishedParameter, group?: string, fallback = source.prop): string {
  return `${source.label ?? fallback}${source.group && source.group !== group ? ` (${source.group})` : ''}`;
}

/** Each `inherits` row by published id. A row whose source this graph lacks is left as an ordinary one. */
export function inheritedRows(graph: Source, editor: EditorDeclaration | undefined, values: Values): Record<string, RowInheritance> {
  const parameters = editor?.parameters ?? [];
  const effective = liveEffectiveValues(graph, editor, values);
  const live = (published: PublishedParameter) => nodeOf(graph, published)?.parameters.find(parameter => parameter.name === published.prop);
  const rows: Record<string, RowInheritance> = {};
  for (const published of parameters) {
    const inheritance = inheritanceOf(published);
    const source = inheritance && parameters.find(candidate => candidate.id === inheritance.param);
    if (!inheritance || !source || effective[source.id] === undefined) continue;
    const isDrivenRow = driven(graph, published);
    const blank = !isDrivenRow && isBlank(inheritance, values[published.id]);
    rows[published.id] = {
      from: sourceLabel(source, published.group, live(source)?.options?.label),
      blank,
      value: effective[published.id],
      revert: blank || isDrivenRow ? undefined : blankFor(inheritance.blank, live(published)?.dataType),
    };
  }
  return rows;
}

/** A live view of a prop holding `value` instead of its own, until an expression or a key drives it. */
export function withValue<T extends object>(prop: T, value: unknown): T {
  return new Proxy(prop, { get: (target, key) => (key === 'value' && !isDriven(target as DrivenProp) ? value : Reflect.get(target, key)) });
}

/** A live view of a text prop holding a number: its number, or `blank` while it is empty. */
export function numberView<T extends object>(prop: T, blank: unknown): T {
  return new Proxy(prop, { get: (target, key) => {
    const value = Reflect.get(target, key);
    return key === 'value' && typeof value === 'string' ? Number(value.trim() === '' ? blank ?? 0 : value) : value;
  } });
}
