/**
 * Unknown flags on run, validate, check and inspect are refused with the
 * nearest valid spelling, and every flag the commands read is in the table.
 */
import { describe, expect, it } from 'vitest';
import { checkRunFlags } from '@/cli/runFlags';
import { VERBS } from '@/cli/verbs';

const options = (verb: string) => VERBS.find((item) => item.name === verb)!.options!;
const check = (verb: string, ...rest: string[]) => checkRunFlags(verb, options(verb), [verb, 'g.cascade', ...rest]);

describe('checkRunFlags', () => {
  it('accepts every flag the run command reads', () => {
    expect(() => check('run', '--frames', '1-3', '--fps', '12', '--out', 'o', '--json', '--no-cache', '--fresh', '--gpu-runs', '--live',
      '--node', 'a', '--node', 'b', '--out-node', 'c', '--env', 'A=1', '--seed', '4', '--timeout', '1000', '--mp4', 'x.mp4', '--crf', '20', '-v')).not.toThrow();
    expect(() => check('check', '--strict', '--fix', '--json')).not.toThrow();
    expect(() => check('inspect', '--help')).not.toThrow();
  });

  it('refuses an unknown flag and names the nearest one', () => {
    expect(() => check('run', '--no-chache')).toThrow(/unknown option --no-chache\. Did you mean "--no-cache"/);
    expect(() => check('run', '--frame', '3')).toThrow(/Did you mean "--frames"/);
    expect(() => check('run', '--zzzzzzzzzz')).toThrow(/Options: .*--frames/);
  });

  it('keeps a flag that belongs to another verb out of this one', () => {
    expect(() => check('inspect', '--fix')).toThrow(/unknown option --fix/);
    expect(() => check('validate', '--frames', '2')).toThrow(/unknown option --frames/);
  });

  it('refuses a value flag with no value and the "=" spelling', () => {
    expect(() => check('run', '--frames')).toThrow(/--frames needs a value/);
    expect(() => check('run', '--frames', '--json')).toThrow(/--frames needs a value/);
    expect(() => check('run', '--frames=5')).toThrow(/write --frames 5/);
  });

  it('does not mistake a flag value for a flag', () => {
    expect(() => check('run', '--env', 'NAME=value', '--json')).not.toThrow();
  });
});
