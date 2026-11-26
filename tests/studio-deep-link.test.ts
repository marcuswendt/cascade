import { describe, expect, it } from 'vitest';
import { buildDeepLinkUrl, frameInRange, parseDeepLink } from '../src/utils/deepLink';
import { VERBS } from '../src/cli/verbs';

describe('Studio deep link', () => {
  it('builds the plain graph URL as before', () => {
    expect(buildDeepLinkUrl('http://127.0.0.1:5173', { graph: 'a b.cascade' })).toBe('http://127.0.0.1:5173/?graph=a%20b.cascade');
  });

  it('adds node and frame, url-encoding subnet paths', () => {
    const url = buildDeepLinkUrl('http://h', { graph: 'g.cascade', node: '/sub 1/blur2', frame: 42 });
    expect(url).toBe('http://h/?graph=g.cascade&node=%2Fsub%201%2Fblur2&frame=42');
    expect(parseDeepLink(new URL(url).search)).toEqual({ graph: 'g.cascade', node: '/sub 1/blur2', frame: 42 });
  });

  it('rejects a non-numeric frame when building', () => {
    expect(() => buildDeepLinkUrl('http://h', { graph: 'g.cascade', frame: Number.NaN })).toThrow(/frame/);
  });

  it('drops bad or empty params when parsing', () => {
    expect(parseDeepLink('?frame=abc&node=&graph=g.cascade')).toEqual({ graph: 'g.cascade' });
    expect(parseDeepLink('')).toEqual({});
    expect(parseDeepLink('?frame=12.5&lock=n3')).toEqual({ frame: 12.5, lock: 'n3' });
  });

  it('checks the frame against the timeline range inclusively', () => {
    expect(frameInRange(1, 1, 250)).toBe(true);
    expect(frameInRange(250, 1, 250)).toBe(true);
    expect(frameInRange(251, 1, 250)).toBe(false);
    expect(frameInRange(Number.NaN, 1, 250)).toBe(false);
  });

  it('the MCP open tool passes node and frame to the CLI', () => {
    const tool = VERBS.find((v) => v.name === 'open')!.mcp![0]!;
    const argv = (tool.call as any).argv;
    const resolve = (f: string) => `/p/${f}`;
    expect(argv({ graph: 'g.cascade' }, resolve)).toEqual(['open', '/p/g.cascade', '--no-open']);
    expect(argv({ graph: 'g.cascade', node: 'blur1', frame: 0 }, resolve)).toEqual(['open', '/p/g.cascade', '--node', 'blur1', '--frame', '0', '--no-open']);
    expect(argv({ graph: 'g.cascade', lock: 'poster-v2' }, resolve)).toEqual(['open', '/p/g.cascade', '--lock', 'poster-v2', '--no-open']);
    expect(Object.keys((tool.inputSchema as any).properties)).toEqual(['graph', 'node', 'frame', 'lock']);
  });
});
