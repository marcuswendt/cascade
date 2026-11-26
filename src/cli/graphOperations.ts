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
