/** One graph's editor section and the drops made on it, shared by the panel test (jsdom) and the export test (node, for esbuild). */
import type { BuildDrag, BuildTarget } from '@/editor/panelBuilder';

export const PROPS = ['fog', 'density', 'sx', 'sy', 'sz', 'size', 'tint'] as const;

export const plain = (id: string, extra: Record<string, unknown> = {}) => ({ id, node: 'shape', prop: id, label: id[0]!.toUpperCase() + id.slice(1), ...extra });

export const ROUND_TRIP = {
  editor: { tabs: ['Main'], outputs: [{ id: 'svg', node: 'shape', port: 'svg', format: 'svg', view: true }] },
  parameters: [plain('fog', { group: 'Mist' }), plain('density', { group: 'Mist' }), plain('sx', { label: 'Pos X' }), plain('sy', { label: 'Pos Y' })],
  /** Each drop as the panel's handle and target labels, and as the edit it stands for. */
  drops: [
    { handle: 'Move Pos Y', target: ['group', 'Same row as Pos X'], drag: { kind: 'param', id: 'sy' }, at: { kind: 'join', id: 'sx' } },
    { handle: 'Move Fog', target: ['group', 'Switch of Mist'], drag: { kind: 'param', id: 'fog' }, at: { kind: 'switch', key: 'Mist' } },
    { handle: 'Move Fog', target: ['tab', 'Main'], drag: { kind: 'param', id: 'fog' }, at: { kind: 'tab', tab: 'Main' } },
  ] as { handle: string; target: [string, string]; drag: BuildDrag; at: BuildTarget }[],
};

/** A project with one exportable node `shape` holding every prop above. */
export function shapeModule(): string {
  const props = PROPS.map(name => `${name}: { type: '${name === 'fog' ? 'bool' : 'float'}', default: ${name === 'fog' ? 'true' : 1} }`).join(', ');
  return `export const definition = {
  apiVersion: 1, runsOn: 'portable', inputs: {}, outputs: { svg: { kind: 'data', type: 'string' } }, props: { ${props} },
} as const;
export function execute(context) { context.outputs.svg.set('<svg/>'); }
`;
}
