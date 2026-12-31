/**
 * Ranked search over node listings, for "do we have a node for this already?".
 *
 * A node's score is the share of the request it answers, 0 to 1: each word
 * counts by how rare it is among the nodes, times where it was found (name,
 * tag, description). Words are compared by stem, or as a synonym at a discount.
 */

export interface Searchable {
  readonly module: string;
  readonly label?: string;
  readonly description?: string;
  readonly tags: readonly string[];
  readonly replaces?: readonly string[];
}

const IN_NAME = 1;
const IN_TAGS = 0.8;
const IN_DESCRIPTION = 0.45;
const AS_SYNONYM = 0.75;
/** Below this share of the request a node is not close; nor below this part of the best score. */
const CLOSE = 0.27;
const CLOSE_TO_BEST = 0.45;

const FILLER = new Set(`a an the this that these those it its is are be as at by of off on onto in into to for from with within and or
  not no my our your i we you me some any one other another do does have has can could would should want need like please
  make makes making made create add put get give use using turn let node nodes thing something what which how when where so them their between
  see show two three few several many same`.split(/\s+/));

/** Everyday words for the same thing. General language only: a word one node lacks belongs in that node's tags. */
const SYNONYMS = [
  'picture image photo photograph visual still',
  'video film movie clip footage',
  'animate animation motion movement move',
  'sound audio music soundtrack',
  '3d geometry solid mesh',
  'print printer printing paper',
  'text words type lettering typography',
  'point dot',
  'colour color hue tint',
  'join merge combine together',
  'cut trim remove',
  'open load read import',
  'save write export',
  'big enlarge upscale scale',
  'small shrink reduce scale',
  'bright dark brightness tone',
  'loud quiet loudness',
  'random noise',
  'repeat copy duplicate instance',
  'compare difference changed',
  'line curve path polyline',
  'soft smooth soften',
  'spin rotate revolve',
];

/** One form for a word's endings: frames, framed, framing. Both sides go through it, so it need not be a real word. */
function stem(word: string): string {
  if (word.length < 4) return word;
  const single = word.replace(/ies$/, 'y').replace(/([^su])s$/, '$1');
  const bare = single.replace(/(?:ing|ed|ly)$/, '');
  const cut = bare !== single && bare.length > 2 && /[aeiouy]/.test(bare) ? bare.replace(/([bdgmnprt])\1$/, '$1') : single;
  return cut.replace(/(t)ion$/, '$1').replace(/(..)e$/, '$1');
}

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const stems = (text: string): Set<string> => new Set(wordsOf(text).map(stem));

/** A node or type name as words: `CopyToPoints`, `POPForce`, `still-crop`. */
export const nameWords = (name: string): string => name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2');

const RELATED = new Map<string, Set<string>>();
for (const group of SYNONYMS.map((line) => [...stems(line)]))
  for (const word of group) RELATED.set(word, new Set([...(RELATED.get(word) ?? []), ...group]));

/** What a request's word may appear as besides itself: louder as loud, and the synonyms of either. */
function alternates(word: string): Set<string> {
  const plain = word.length > 5 ? stem(word.replace(/([bdgmnprt])\1(?=e(?:r|st)$)/, '$1').replace(/(?:er|est|en|y)$/, '')) : word;
  return new Set([plain, ...(RELATED.get(stem(word)) ?? []), ...(RELATED.get(plain) ?? [])]);
}

/** The nodes close to `request`, best first, with their score. Empty when none is; `counts` leaves a node out of what sets the bar. */
export function searchNodes<Node extends Searchable>(nodes: readonly Node[], request: string, counts: (node: Node) => boolean = () => true): { node: Node; score: number }[] {
  const all = [...new Set(wordsOf(request))];
  const asked = all.filter((word) => !FILLER.has(word));
  const words = (asked.length ? asked : all).map((word) => ({ word: stem(word), others: alternates(word) }));
  const indexed = nodes.map((node) => {
    const [, space = '', name = node.module] = /^(?:\w+\.)?(?:(\w+)\.)?([^.]+)$/.exec(node.module) ?? [];
    return { node, fields: [[IN_NAME, stems(`${nameWords(name)} ${node.label ?? ''}`)], [IN_TAGS, stems([...node.tags, ...(node.replaces ?? [])].join(' '))], [IN_DESCRIPTION, stems(`${space} ${node.description ?? ''}`)]] as const };
  });
  const scores = indexed.map(() => 0);
  let total = 0;
  for (const { word, others } of words) {
    const found = indexed.map(({ fields }) => Math.max(...fields.map(([weight, has]) =>
      has.has(word) ? weight : [...others].some((other) => has.has(other)) ? weight * AS_SYNONYM : 0)));
    // A word no node has still counts against every node, as much as a word three have.
    const rarity = Math.log(1 + nodes.length / (found.filter(Boolean).length || 3));
    total += rarity;
    found.forEach((where, index) => { scores[index]! += where * rarity; });
  }
  const ranked = indexed.map(({ node }, index) => ({ node, score: total ? scores[index]! / total : 0 })).sort((a, b) => b.score - a.score);
  const bar = Math.max(CLOSE, CLOSE_TO_BEST * (ranked.find(({ node }) => counts(node))?.score ?? 0));
  return ranked.filter(({ score }) => score >= bar);
}
