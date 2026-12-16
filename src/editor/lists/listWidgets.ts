/**
 * A list field as Studio's own widgets take it: a plain prop for NumberInput,
 * a plain port for PortEditor, and what PortEditor sends back as field data.
 */
import type { Prop } from '@/types/node.types';
import type { EditorListField } from '../../../packages/contracts/src/index.js';
import { colorHex, normalizeColorTuple } from '../components/typePresentation';

export const isNumeric = (field: EditorListField) => field.control === 'number' || field.control === 'int';

export function fieldProp(field: EditorListField, value: unknown): Prop {
  const integer = field.control === 'int';
  const { min, max, step = integer ? 1 : undefined } = field;
  return { value, type: integer ? 'int' : 'number', params: { min, max, step, integer } } as Prop;
}

/** `#abc`, `#abcd` and colour names as the full hex the colour widget reads. */
function fullHex(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  if (/^#[\da-f]{3,4}$/i.test(value)) return `#${[...value.slice(1)].map(digit => digit + digit).join('')}`;
  if (value.startsWith('#') || typeof document === 'undefined') return value;
  const context = document.createElement('canvas').getContext('2d');
  if (!context) return value;
  context.fillStyle = value;
  return context.fillStyle;
}

const TYPES: Partial<Record<EditorListField['control'], string>> = { toggle: 'bool', color: 'color' };

export function fieldPort(field: EditorListField, value: unknown) {
  const { min, max, step } = field;
  const choices = field.control !== 'select' ? undefined : (field.options ?? [])
    .map(option => (typeof option === 'object' ? option : { value: option, label: option, disabled: false }))
    .filter(option => !option.disabled || option.value === value)
    .map(option => ({ value: option.value, label: option.label ?? option.value }));
  return {
    name: field.label ?? field.key,
    dataType: field.control === 'vector' ? `vec${field.length ?? 3}` : TYPES[field.control] ?? 'string',
    value: field.control === 'color' ? fullHex(value) : value,
    connections: [],
    options: { min, max, step, choices },
  };
}

/** The colour widget sends an RGBA tuple; a list stores hex, with alpha only when it is not opaque. */
export function fromWidget(field: EditorListField, value: unknown): unknown {
  if (field.control !== 'color' || !Array.isArray(value)) return value;
  const alpha = Math.round(normalizeColorTuple(value)[3] * 255);
  return colorHex(value) + (alpha < 255 ? alpha.toString(16).padStart(2, '0') : '');
}
