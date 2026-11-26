import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { pickReturnFile, versionArgs } from '../src/cli/locks/cairnReturn';
import { resolveOpenLock } from '../src/cli/viewCommands';
import { VERBS } from '../src/cli/verbs';

describe('cascade return', () => {
  it('prefers a picture among the replayed files', () => {
    expect(pickReturnFile(['/o/a.json', '/o/b.png', '/o/c.png'])).toBe('/o/b.png');
    expect(pickReturnFile(['/o/a.mp4'])).toBe('/o/a.mp4');
    expect(() => pickReturnFile([])).toThrow(/no output file/);
  });

  it('builds the cairn assets version call with graph and lock', () => {
    expect(versionArgs({ asset: 'ast_1', file: '/o/x.png', graph: 'poster.cascade', lock: 'poster-v2' })).toEqual([
      'assets', 'version', 'ast_1', '--file', '/o/x.png', '--graph', 'poster.cascade', '--lock', 'poster-v2',
    ]);
    expect(versionArgs({ asset: 'a', file: 'f', graph: 'g', lock: 'l', prompt: 'warmer' }).slice(-2)).toEqual(['--prompt', 'warmer']);
  });

  it('is registered for the CLI and MCP', () => {
    const verb = VERBS.find((v) => v.name === 'return');
    expect(verb?.mcp?.[0]?.name).toBe('return');
  });
});

describe('cascade open --lock', () => {
  function project(graphFile: string): { dir: string; graph: string } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-open-lock-'));
    fs.mkdirSync(path.join(dir, 'locks'));
    fs.writeFileSync(path.join(dir, 'locks', 'poster-v2.json'), JSON.stringify({
      format: 'cascade.lock', version: 1, id: 'poster-v2', graph: { file: graphFile, node: 'blur3' },
    }));
    return { dir, graph: path.join(dir, 'poster.cascade') };
  }

  it('reads the node from a lock made from this graph', async () => {
    const { graph } = project('poster.cascade');
    expect(await resolveOpenLock(graph, 'poster-v2')).toEqual({ id: 'poster-v2', node: 'blur3' });
  });

  it('refuses a lock from another graph, and a missing lock', async () => {
    const { graph } = project('other.cascade');
    await expect(resolveOpenLock(graph, 'poster-v2')).rejects.toThrow(/other\.cascade/);
    await expect(resolveOpenLock(graph, 'nope')).rejects.toThrow(/No lock/);
  });
});
