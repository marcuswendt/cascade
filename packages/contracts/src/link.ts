/**
 * The Link module on a `Line` annotation: which two elements the line joins,
 * what it says, and how far the decision it stands for has got.
 *
 * Every field is optional, so a line saved before Links existed loads and
 * saves back byte for byte. `from` and `to` are element ids (a node or an
 * annotation); a line whose end names no element keeps its drawn
 * `position` / `endPosition` for that end. `mark` is `open` when absent and is
 * omitted when `open`, like an animation key's `smooth` interpolation.
 *
 * The canvas package mirrors these types in packages/canvas/src/types.ts,
 * since it imports nothing outside itself.
 */

const LINK_MARKS = ["open", "picked", "dropped"] as const;
export type LinkMark = (typeof LINK_MARKS)[number];

export interface CascadeDocumentLink {
  readonly from?: string;
  readonly to?: string;
  readonly label?: string;
  readonly mark?: LinkMark;
}

/** A link's mark, `open` when it has none. */
export function linkMark(link: { readonly mark?: unknown }): LinkMark {
  return LINK_MARKS.includes(link.mark as LinkMark) ? (link.mark as LinkMark) : "open";
}

/**
 * The Link fields of a serialized or in-memory line, and nothing else: empty
 * ids and labels, non-strings and unknown marks are dropped, and `open` is
 * left out. Reading and writing both go through it, so the saved form is the
 * same whichever way a line came in.
 */
export function pickLink(source: Readonly<Record<string, unknown>>): CascadeDocumentLink {
  const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined);
  const mark = linkMark(source);
  return {
    ...(text(source.from) && { from: text(source.from) }),
    ...(text(source.to) && { to: text(source.to) }),
    ...(text(source.label) && { label: text(source.label) }),
    ...(mark !== "open" && { mark }),
  };
}
