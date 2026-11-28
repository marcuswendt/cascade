/**
 * Unknown-flag check for `cascade run|validate|check|inspect`. These commands
 * read their flags with `args.includes`, so a misspelt one (`--no-chache`,
 * `--frame 3`) was silently ignored and the graph ran with the default. The
 * options table on the verb's row lists what it takes; anything else is refused
 * with the nearest valid spelling.
 */
import { didYouMean } from './nearest.js';
import type { OptionKind } from './verbs.js';

/** Flags every command accepts that are handled before the verb runs. */
const GLOBAL = ['help', 'version'];
const SHORT: Readonly<Record<string, string>> = { v: 'verbose', h: 'help' };

/**
 * Throws a sentence naming the first flag `options` does not list, or a value
 * flag whose value is missing. `args` is the whole command line, verb first.
 */
export function checkRunFlags(verb: string, options: Readonly<Record<string, OptionKind>>, args: readonly string[]): void {
  const known = [...Object.keys(options), ...GLOBAL];
  for (let index = 2; index < args.length; index += 1) {
    const arg = args[index]!;
    if (!arg.startsWith('-') || arg === '-') continue;
    const given = arg.startsWith('--') ? arg.slice(2) : SHORT[arg.slice(1)];
    const [name, inline] = given === undefined ? [undefined, undefined] : given.split(/=(.*)/s, 2);
    if (name === undefined || !known.includes(name)) {
      const hint = didYouMean(arg.replace(/^-+/, ''), known).replace(/"([^"]+)"/g, '"--$1"');
      throw new Error(`cascade ${verb}: unknown option ${arg}.${hint || ` Options: ${Object.keys(options).map((item) => `--${item}`).join(', ')}.`}`);
    }
    const kind = options[name];
    if (inline !== undefined) throw new Error(`cascade ${verb}: write --${name} ${kind === 'flag' ? '' : inline}`.trim() + ' (a space, not "=").');
    if (kind === 'value' || kind === 'list') {
      const next = args[index + 1];
      if (next === undefined || next.startsWith('-')) throw new Error(`cascade ${verb}: --${name} needs a value`);
      index += 1;
    }
  }
}
