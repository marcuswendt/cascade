/**
 * Copy parameters as JSON, and apply JSON someone pasted: one flat object of
 * published values by parameter id and lists by list id. Where a list and a
 * parameter share an id, the key is the list's.
 */
import { coerceValue, controlOf } from '@cascade/runtime/editor';
import type { EditorDeclaration, JsonValue, PublishedParameter } from '../../../packages/contracts/src/index.js';
import { listItemsFrom, listText, parseListValue, serializeListValue, type PropChange, type ReadProp } from './listItems';

export type AppliedJson = { ok: true; changes: PropChange[]; warnings: string[] } | { ok: false; error: string };

/** `read` gives a prop's current value (`graphReader`). Lists are written as arrays, or as their raw text when it does not parse. */
export function copyParametersJson(editor: EditorDeclaration, read: ReadProp): string {
  const values: Record<string, unknown> = {};
  for (const parameter of editor.parameters ?? []) values[parameter.id] = read(parameter.node, parameter.prop);
  for (const list of editor.lists ?? []) {
    const text = listText(read(list.node, list.prop));
    const parsed = parseListValue(text, list);
    values[list.id] = parsed.ok ? parsed.items : text;
  }
  return JSON.stringify(values, null, 2);
}

/** A select that publishes no options takes the prop's, which are not known here: any text or number passes. */
function parameterValue(parameter: PublishedParameter, value: unknown, current: unknown): JsonValue | undefined {
  if (controlOf(parameter, current) === 'select' && !parameter.options?.length)
    return typeof value === 'string' || typeof value === 'number' ? value : undefined;
  return coerceValue(parameter, value, current).value;
}

/**
 * Checks pasted JSON and returns every write it makes, for the caller to apply
 * as one undo step. All or nothing: one value of the wrong type is an error.
 * Unknown keys are warnings, and ids it does not mention stay as they are. A
 * parameter that declares no control is checked against its current value, when
 * `read` is given.
 */
export function applyParametersJson(editor: EditorDeclaration, text: string, read?: ReadProp): AppliedJson {
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch (cause) {
    return { ok: false, error: `Not valid JSON: ${(cause as Error).message}` };
  }
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return { ok: false, error: 'Expected a JSON object of parameter values' };
  const changes: PropChange[] = [];
  const warnings: string[] = [];
  for (const [id, value] of Object.entries(input)) {
    const list = editor.lists?.find(candidate => candidate.id === id);
    const parameter = editor.parameters?.find(candidate => candidate.id === id);
    if (list) {
      const parsed = typeof value === 'string' ? parseListValue(value, list) : listItemsFrom(value, list);
      if (!parsed.ok) return parsed;
      changes.push({ node: list.node, prop: list.prop, value: serializeListValue(parsed.items) });
    } else if (parameter) {
      const current = read?.(parameter.node, parameter.prop);
      const accepted = parameterValue(parameter, value, current);
      if (accepted === undefined)
        return { ok: false, error: `${parameter.label ?? id}: ${JSON.stringify(value)} does not fit its ${controlOf(parameter, current)} control` };
      changes.push({ node: parameter.node, prop: parameter.prop, value: accepted });
    } else warnings.push(`Unknown parameter "${id}" ignored`);
  }
  return { ok: true, changes, warnings };
}
