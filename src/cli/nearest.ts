/**
 * "Did you mean": the few known names closest to one that was not found.
 * Shared by the CLI's refusals (an unknown flag, an unknown node type) so each
 * one names the likely fix instead of only the miss.
 */

/** Edit distance between two strings (insert, delete, substitute: 1 each). */
export function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const above = row[j]!;
      row[j] = Math.min(above + 1, row[j - 1]! + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length]!;
}

/**
 * Up to `limit` of `choices` that look like `word`: a substring either way, or
 * within a small edit distance (a third of the word's length, at least 2),
 * closest first. Case is ignored.
 */
export function nearest(word: string, choices: readonly string[], limit = 3): string[] {
  const lower = word.toLowerCase();
  const reach = Math.max(2, Math.floor(lower.length / 3));
  return choices
    .map((choice) => {
      const other = choice.toLowerCase();
      const contained = lower.length >= 3 && (other.includes(lower) || (other.length >= 3 && lower.includes(other)));
      return { choice, score: contained ? 0 : editDistance(other, lower) };
    })
    .filter((item) => item.score <= reach)
    .sort((a, b) => a.score - b.score || a.choice.localeCompare(b.choice))
    .slice(0, limit)
    .map((item) => item.choice);
}

/** ` Did you mean "a" or "b"?` (with the leading space), or an empty string when nothing is close. */
export function didYouMean(word: string, choices: readonly string[], limit = 3): string {
  const close = nearest(word, choices, limit);
  return close.length ? ` Did you mean ${close.map((choice) => `"${choice}"`).join(' or ')}?` : '';
}
