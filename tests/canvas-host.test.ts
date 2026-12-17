/**
 * @cascade/canvas host seams: node renderers by type, theme tokens, the keys a
 * read-only canvas ignores, and per-mount overrides of a shared host.
 */
import { describe, expect, it } from 'vitest';
import { isEditKey, nodeRendererFor, themeStyle, withOverrides, type CanvasHost } from '../packages/canvas/src/host';

const key = (k: string, mods: { meta?: boolean; ctrl?: boolean; alt?: boolean } = {}) =>
  ({ key: k, metaKey: !!mods.meta, ctrlKey: !!mods.ctrl, altKey: !!mods.alt });

describe('@cascade/canvas host', () => {
  it('picks a node body by type, then the host default, then NodeUI', () => {
    const Thread = { name: 'Thread' };
    const Body = { name: 'Body' };
    const NodeUI = { name: 'NodeUI' };
    expect(nodeRendererFor({ nodes: { 'cascade.core.Thread': Thread } } as never, 'cascade.core.Thread', NodeUI)).toBe(Thread);
    expect(nodeRendererFor({ nodes: { 'cascade.core.Thread': Thread } } as never, 'cascade.core.Null', NodeUI)).toBe(NodeUI);
    expect(nodeRendererFor({ node: Body } as never, 'cascade.core.Null', NodeUI)).toBe(Body);
    expect(nodeRendererFor({} as never, undefined, NodeUI)).toBe(NodeUI);
  });

  it('writes theme tokens as custom properties, and refuses ones that would break the style', () => {
    expect(themeStyle(undefined)).toBe('');
    expect(themeStyle({ 'surface-void': '#101010', 'text-bright': 'white' })).toBe('--surface-void: #101010; --text-bright: white');
    expect(themeStyle({ 'a;b': 'red', ok: 'x; color: red' })).toBe('');
  });

  it('read-only ignores the keys that edit, keeps the ones that look', () => {
    for (const edit of [key('Delete'), key('Backspace'), key('x', { meta: true }), key('v', { ctrl: true }), key('d', { meta: true }), key('g', { meta: true }), key('G', { meta: true }), key('c'), key('b')])
      expect(isEditKey(edit), edit.key).toBe(true);
    for (const look of [key('c', { meta: true }), key('a', { meta: true }), key('h'), key('0'), key('+'), key('/'), key('Escape'), key('i'), key('o')])
      expect(isEditKey(look), look.key).toBe(false);
  });

  it('a mount overrides renderers and theme without touching the shared host', () => {
    const host = {
      renderers: { icon: 'Icon', preview: 'Preview' },
      theme: { getPortColor: () => 'red', dataTypeColors: {} },
    } as unknown as CanvasHost;
    expect(withOverrides(host, {})).toBe(host);
    const mounted = withOverrides(host, { renderers: { nodes: { Card: 'CardBody' } }, theme: { tokens: { 'surface-void': 'black' } } });
    expect(mounted.renderers).toMatchObject({ icon: 'Icon', nodes: { Card: 'CardBody' } });
    expect(mounted.theme.tokens).toEqual({ 'surface-void': 'black' });
    expect(mounted.theme.getPortColor(null)).toBe('red');
    expect(host.renderers.nodes).toBeUndefined();
  });
});
