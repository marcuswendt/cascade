/**
 * The layout score in words and as `--json` data: what `cascade check` and
 * `cascade graph layout` print, and the warning after an edit that made a
 * graph harder to read.
 */

import { layoutCounts, type DocumentLayoutScore, type GraphEditOperation } from '../../packages/runtime/src/edit/index.js';

export type LayoutCounts = ReturnType<typeof layoutCounts>;

/** What costs, worst first, in the words of a report. */
const KINDS = [
  ['overlaps', 'overlap', 'overlaps'],
  ['upward', 'wire running up', 'wires running up'],
  ['crossings', 'wire crossing', 'wire crossings'],
  ['behindBox', 'wire behind a node or note', 'wires behind a node or note'],
  ['captionHits', 'wire over a caption', 'wires over a caption'],
  ['misaligned', 'node just off a row or column', 'nodes just off a row or column'],
] as const;

/** Examples listed per kind and level; a tangled graph has thousands. */
const EXAMPLES = 8;
/** A rise worth a warning: anything a wire or box does wrong, not a node or two off a row. */
const WORSE = 4;
/** Operations that place nothing. */
const STILL = new Set<unknown>(['set', 'node.color'] satisfies GraphEditOperation['op'][]);

/** `cost 13: 2 wire crossings, 1 node just off a row or column`, or `clean`; levels too big to score are named. */
export function layoutLine(counts: LayoutCounts): string {
  const found = KINDS.filter(([key]) => counts[key]).map(([key, one, many]) => `${counts[key]} ${counts[key] === 1 ? one : many}`);
  const scored = found.length ? `cost ${counts.cost}: ${found.join(', ')}` : 'clean';
  if (!counts.unscored) return scored;
  const skipped = `not scored, too big: ${counts.unscored.map((level) => level ?? 'the top level').join(', ')}`;
  return found.length ? `${scored}; ${skipped}` : skipped;
}

/** The score as data: the totals, then each level that is not clean with examples of what was counted. */
export function layoutReport(score: DocumentLayoutScore) {
  return {
    ...layoutCounts(score),
    levels: score.levels.filter((level) => level.cost > 0).map(({ level, cost, details }) => ({
      level,
      cost,
      ...Object.fromEntries(KINDS.filter(([key]) => details[key].length).map(([key]) => [key, details[key].slice(0, EXAMPLES)])),
    })),
  };
}

export const canWorsenLayout = (operations: readonly { readonly op?: unknown }[]) => operations.some(({ op }) => !STILL.has(op));

/** The warning for an edit that made the graph harder to read, or `null`. */
export function layoutWarning(before: LayoutCounts, after: LayoutCounts, file: string): string | null {
  // A level that was too big to score before has no cost to compare with.
  if (after.cost - before.cost < WORSE || before.unscored?.some((level) => !after.unscored?.includes(level))) return null;
  const worse = KINDS.filter(([key]) => after[key] > before[key])
    .map(([key, one, many]) => `${after[key]} ${after[key] === 1 ? one : many} (was ${before[key]})`);
  return `This edit made the graph harder to read: ${worse.join(', ')}; layout cost ${before.cost} -> ${after.cost}. "cascade graph layout ${file}" (MCP graph_layout) tidies it`;
}
