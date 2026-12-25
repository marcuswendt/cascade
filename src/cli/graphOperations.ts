/**
 * The command line of each graph editing verb as one edit operation.
 *
 * The verb table (verbs.ts) holds each verb's name, usage and options; this
 * file holds what turns its operands and options into a `GraphEditOperation`,
 * keyed by verb name. Only `graphCommands.ts` reads it, so it stays off the
 * CLI's start-up path.
 */

import type { GraphEditOperation } from '../../packages/runtime/src/edit/index.js';
import type { ParsedArguments } from './verbs.js';

type Operation = (operands: readonly string[], parsed: ParsedArguments) => GraphEditOperation;

export const GRAPH_OPERATIONS: Readonly<Record<string, Operation>> = {
  'graph layout': (_operands, { values, lists }) => ({
    op: 'layout',
    ...(values.in ? { in: values.in } : {}),
    ...(lists.pin?.length ? { pinned: idList(lists.pin) } : {}),
  }),
  'node add': (operands, { values, lists }) => {
    const module = required(operands[0], 'cascade node add <graph> <type>');
    const set = Object.fromEntries((lists.set ?? []).map((pair) => splitPair(pair, '--set', '=')));
    return {
      op: 'node.add',
      module,
      ...(values.name ? { id: values.name } : {}),
      ...(values.in ? { in: values.in } : {}),
      ...(values.at ? { position: point(values.at) } : {}),
      ...(values.comment ? { comment: values.comment } : {}),
      ...(Object.keys(set).length ? { set, fromText: true } : {}),
    };
  },
  'node rm': (operands, { flags }) => ({ op: 'node.remove', id: required(operands[0], 'cascade node rm <graph> <node>'), recursive: flags.has('recursive') }),
  'node move': (operands, { values }) => ({
    op: 'node.move', nodes: nonEmpty(operands, 'cascade node move <graph> <node>... [--to <subnet|root>] [--at x,y]'),
    ...(values.to ? { to: values.to } : {}), ...(values.at ? { position: point(values.at) } : {}),
  }),
  'node color': (operands, { values }) => {
    const usage = 'cascade node color <graph> <node>... --color <hex|none>';
    return { op: 'node.color', nodes: nonEmpty(operands, usage), color: colorOrNone(required(values.color, usage)) };
  },
  'node caption': (operands, { values }) => {
    const usage = 'cascade node caption <graph> <node>... --side <below|right>';
    return { op: 'node.caption', nodes: nonEmpty(operands, usage), side: required(values.side, usage) as 'right' };
  },
  'annotation add': (operands, parsed) => {
    const usage = 'cascade annotation add <graph> <text|sticky|frame> [text]';
    return {
      op: 'annotation.add',
      kind: required(operands[0], usage) as 'text',
      ...(parsed.values.name ? { id: parsed.values.name } : {}),
      ...(parsed.values.in ? { in: parsed.values.in } : {}),
      ...annotationFields(operands[1], parsed),
    };
  },
  'annotation set': (operands, parsed) => ({ op: 'annotation.set', id: required(operands[0], 'cascade annotation set <graph> <annotation> [text]'), ...annotationFields(operands[1], parsed) }),
  'annotation rm': (operands) => ({ op: 'annotation.remove', id: required(operands[0], 'cascade annotation rm <graph> <annotation>') }),
  connect: (operands, { flags }) => ({
    op: 'connect',
    from: required(operands[0], 'cascade connect <graph> <node.output> <node.input>'),
    to: required(operands[1], 'cascade connect <graph> <node.output> <node.input>'),
    ...(flags.has('no-layout') ? { layout: false } : {}),
  }),
  disconnect: (operands) => operands[1]
    ? { op: 'disconnect', from: operands[0]!, to: operands[1] }
    : { op: 'disconnect', to: required(operands[0], 'cascade disconnect <graph> <node.output> <node.input>') },
  set: (operands, { values, lists, flags }) => {
    const target = required(operands[0], 'cascade set <graph> <node.param> <value>');
    const keys = (lists.key ?? []).map((pair) => {
      const [frame, value] = splitPair(pair, '--key', '=');
      return { frame: Number(frame), value: Number(value) };
    });
    const operation: GraphEditOperation = {
      op: 'set',
      target,
      ...(operands[1] !== undefined ? { value: operands[1], fromText: true } : {}),
      ...(values.expr !== undefined ? { expression: values.expr } : {}),
      ...(flags.has('clear-expr') ? { expression: null } : {}),
      ...(keys.length ? { keys } : {}),
      ...(lists['remove-key']?.length ? { removeKeys: lists['remove-key'].map(Number) } : {}),
      ...(values.interp ? { interpolation: interpolation(values.interp) } : {}),
      ...(flags.has('unset') ? { unset: true } : {}),
    };
    if (Object.keys(operation).length === 2) throw new Error('cascade set needs a value, --expr, --clear-expr, --key, --remove-key or --unset');
    return operation;
  },
  'subnet create': (operands, { values }) => ({
    op: 'subnet.create',
    nodes: nonEmpty(operands, 'cascade subnet create <graph> <node>...'),
    ...(values.name ? { id: values.name } : {}),
    ...(values.label ? { label: values.label } : {}),
  }),
  'subnet move': (operands, { values }) => ({ op: 'subnet.move', nodes: nonEmpty(operands, 'cascade subnet move <graph> <node>... --to <subnet|root>'), to: required(values.to, '--to <subnet|root>') }),
  'subnet dissolve': (operands) => ({ op: 'subnet.dissolve', id: required(operands[0], 'cascade subnet dissolve <graph> <subnet>') }),
};

/** The options `annotation add` and `annotation set` share; the editor checks their values. */
function annotationFields(text: string | undefined, { values, lists }: ParsedArguments) {
  return {
    ...(text !== undefined ? { text } : {}),
    ...(values.color ? { color: colorOrNone(values.color) } : {}),
    ...(values['font-size'] ? { fontSize: Number(values['font-size']) } : {}),
    ...(values.size ? { size: size(values.size) } : {}),
    ...(values.at ? { position: point(values.at) } : {}),
    ...(lists.around?.length ? { around: idList(lists.around) } : {}),
  };
}

/** `--around a,b --around c`: every id named. */
const idList = (lists: readonly string[]): string[] => lists.flatMap((names) => names.split(',')).filter(Boolean);

const colorOrNone = (text: string): string | null => (text === 'none' ? null : text);

/** `320x120`, or `320` for a text or sticky that grows with its text. */
function size(text: string): { width: number; height?: number } {
  const match = /^(\d+(?:\.\d+)?)(?:x(\d+(?:\.\d+)?))?$/.exec(text);
  if (!match) throw new Error(`--size takes <width>x<height> or <width> (got "${text}")`);
  return { width: Number(match[1]), ...(match[2] ? { height: Number(match[2]) } : {}) };
}

function required(value: string | undefined, usage: string): string {
  if (!value) throw new Error(`usage: ${usage}`);
  return value;
}

function nonEmpty(values: readonly string[], usage: string): string[] {
  if (!values.length) throw new Error(`usage: ${usage}`);
  return [...values];
}

function splitPair(pair: string, flag: string, separator: string): [string, string] {
  const at = pair.indexOf(separator);
  if (at <= 0) throw new Error(`${flag} takes name${separator}value (got "${pair}")`);
  return [pair.slice(0, at), pair.slice(at + 1)];
}

function point(text: string): { x: number; y: number } {
  const [x, y] = text.split(',').map(Number);
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error(`--at takes x,y (got "${text}")`);
  return { x: x!, y: y! };
}

function interpolation(text: string): 'constant' | 'linear' | 'smooth' {
  if (text === 'constant' || text === 'linear' || text === 'smooth') return text;
  throw new Error(`--interp is constant, linear or smooth (got "${text}")`);
}
