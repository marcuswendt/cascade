import { describe, expect, it } from 'vitest';
import { modeFromSearch, urlWithMode } from '../src/editor/editorMode';
import { galleryGroups, galleryTiers } from '../src/editor/galleryGroups';
import { isCorePreset, type EditorPreset } from '../packages/contracts/src/index.js';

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

describe('gallery tiers', () => {
  const look = { id: 'look', appliesPresets: true, options: [{ value: 'A', group: 'Sphere' }, { value: 'B', group: 'Boolean' }] };
  const plain: EditorPreset[] = [{ id: 'rig-a', label: 'rig-a', values: { rig: 'a' } }, { id: 'b', label: 'b', values: { look: 'B' } }, { id: 'a', label: 'a', values: { look: 'A' } }];

  it('is exactly galleryGroups when no preset is core', () => {
    expect(galleryTiers(plain, [look])).toEqual({ core: [], groups: galleryGroups(plain, [look]) });
    expect(galleryTiers(plain, [])).toEqual({ core: [], groups: galleryGroups(plain, []) });
    const experiments = plain.map(p => ({ ...p, tier: 'experiment' as const }));
    expect(galleryTiers(experiments, []).core).toEqual([]);
  });

  it('takes pinned, tier or status core, in declared order, and groups the rest', () => {
    const tiered: EditorPreset[] = [
      { ...plain[0], status: 'core' }, plain[1], { ...plain[2], pinned: true }, { id: 'c', label: 'c', values: {}, tier: 'core' },
      { id: 'd', label: 'd', values: {}, pinned: false, status: 'experiment' },
    ];
    const { core, groups } = galleryTiers(tiered, [look]);
    expect(core.map(p => p.id)).toEqual(['rig-a', 'a', 'c']);
    expect(groups.map(group => [group.name, group.presets.map(p => p.id)])).toEqual([['Boolean', ['b']], ['More', ['d']]]);
  });

  it('reads the commons look status field as a tier', () => {
    expect(isCorePreset({ id: 'margot-bite', label: 'Margot · bite', values: {}, status: 'core' })).toBe(true);
    expect(isCorePreset({ id: 'pleats-teal', label: 'Pleats', values: {}, status: 'experiment' })).toBe(false);
  });
});
