import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseDeclaredLibraries, undeclaredLibraryErrors, libraryOfModule } from '../packages/runtime/src/libraries';
import { assertLibrariesDeclared } from '../src/cli/projectLibraries';

describe('cascade.json libraries', () => {
  it('reads the library of a module id', () => {
    expect(libraryOfModule('cascade.video.Encode')).toBe('video');
    expect(libraryOfModule('project.Multiply')).toBeNull();
  });

  it('accepts optional and standard names, absent means none, and rejects the rest', () => {
    expect(parseDeclaredLibraries(undefined)).toEqual([]);
    expect(parseDeclaredLibraries(['video', 'image', 'video'])).toEqual(['video', 'image']);
    expect(() => parseDeclaredLibraries('video')).toThrow(/array/);
    expect(() => parseDeclaredLibraries(['vidoe'])).toThrow(/"vidoe" is not a node library/);
  });

  it('reports an undeclared optional library, never a standard one', () => {
    const nodes = [{ id: 'a', module: 'cascade.image.Blur' }, { id: 'b', module: 'cascade.audio.Fft' }, { module: 'project.X' }];
    expect(undeclaredLibraryErrors(nodes, [])).toEqual([expect.stringContaining('cascade.audio.Fft (node b)')]);
    expect(undeclaredLibraryErrors(nodes, ['audio'])).toEqual([]);
  });

  it('check fails clearly until the project declares the library', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-libs-'));
    const file = path.join(dir, 'g.cascade');
    const document = { nodes: [{ id: 'n1', module: 'cascade.video.Encode' }] };
    await expect(assertLibrariesDeclared(file, document)).rejects.toThrow(/optional "video" library.*"libraries": \["video"\]/);
    fs.writeFileSync(path.join(dir, 'cascade.json'), JSON.stringify({ libraries: ['video'] }));
    await expect(assertLibrariesDeclared(file, document)).resolves.toBeUndefined();
  });

  it('leaves graphs with only standard libraries alone', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-libs-'));
    await expect(assertLibrariesDeclared(path.join(dir, 'g.cascade'), { nodes: [{ id: 'a', module: 'cascade.geo.Circle' }] })).resolves.toBeUndefined();
  });
});
