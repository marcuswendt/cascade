import { describe, expect, it } from 'vitest';
import { modeFromSearch, urlWithMode } from '../src/editor/editorMode';
import { galleryGroups } from '../src/editor/galleryGroups';
import type { EditorPreset } from '../packages/contracts/src/index.js';

describe('page mode from the URL', () => {
  it('reads gallery, editor and studio, and falls back to the page default', () => {
    expect(modeFromSearch('?mode=gallery')).toBe('gallery');
    expect(modeFromSearch('?mode=studio', 'gallery')).toBe('studio');
    expect(modeFromSearch('', 'gallery')).toBe('gallery');
    expect(modeFromSearch('?mode=nonsense', 'editor')).toBe('editor');
  });

  it('leaves the default out of the URL and writes any other mode', () => {
    expect(urlWithMode('https://pulse.field.io/volumes/?mode=editor', 'gallery', 'gallery')).toBe('https://pulse.field.io/volumes/');
    expect(urlWithMode('https://pulse.field.io/volumes/', 'editor', 'gallery')).toBe('https://pulse.field.io/volumes/?mode=editor');
    expect(urlWithMode('http://localhost/?mode=editor', 'studio')).toBe('http://localhost/');
  });
});

describe('gallery groups', () => {
  const preset = (id: string, look?: string): EditorPreset => ({ id, label: id, values: look ? { look } : { rig: id } });
  const presets = [preset('rig-a'), preset('b', 'B'), preset('a', 'A')];

  it('follows the groups of the parameter that applies presets, the rest after', () => {
    const look = { id: 'look', appliesPresets: true, options: [{ value: 'A', group: 'Sphere' }, { value: 'B', group: 'Boolean' }] };
    expect(galleryGroups(presets, [look]).map(group => [group.name, group.presets.map(p => p.id)])).toEqual([
      ['Sphere', ['a']], ['Boolean', ['b']], ['More', ['rig-a']],
    ]);
  });

  it('lists every preset in declared order without one', () => {
    expect(galleryGroups(presets, [])).toEqual([{ name: '', presets }]);
  });
});
