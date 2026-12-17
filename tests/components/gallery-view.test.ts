// @vitest-environment jsdom
import { render } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import GalleryView from '@/editor/GalleryView.svelte';
import type { EditorPreset } from '../../packages/contracts/src/index.js';

const preset = (id: string, extra: Partial<EditorPreset> = {}): EditorPreset => ({ id, label: id, values: { rig: id }, ...extra });
/** Markup without Svelte's style hash and block anchors, which change with the stylesheet and the template, not the page. */
const markup = (html: string) => html.replace(/ ?svelte-[a-z0-9]+/g, '').replace(/ class=""/g, '').replace(/<!---->/g, '').replace(/>\s+</g, '><');

// What GalleryView drew at 0.26.4, before tiers (captured from that build).
const UNTIERED = '<div class="gallery" role="region" aria-label="Gallery"><header><h1>Pulse</h1><button class="editor">Editor</button></header><ul><li><button aria-label="Open a"><img alt="" loading="lazy" src="gallery/1.jpg"><span class="label">a</span></button></li><li><button aria-label="Open b"><span class="blank"></span><span class="label">b</span></button></li></ul></div>';
const GROUPED = '<div class="gallery" role="region" aria-label="Gallery"><header><h1>Pulse</h1><button class="editor">Editor</button></header><h2>Sphere</h2><ul><li><button aria-label="Open a"><span class="blank"></span><span class="label">a</span></button></li></ul><h2>More</h2><ul><li><button aria-label="Open b"><span class="blank"></span><span class="label">b</span></button></li></ul></div>';
const look = { id: 'rig', appliesPresets: true, options: [{ value: 'a', group: 'Sphere' }] };

describe('GalleryView', () => {
  it('draws a graph without tiers as it did before tiers', () => {
    const plain = render(GalleryView, { props: { title: 'Pulse', presets: [preset('a'), preset('b')], thumbnails: { a: 'gallery/1.jpg' } } });
    expect(markup(plain.container.innerHTML)).toBe(UNTIERED);
    const grouped = render(GalleryView, { props: { title: 'Pulse', presets: [preset('a'), preset('b')], parameters: [look] } });
    expect(markup(grouped.container.innerHTML)).toBe(GROUPED);
  });

  it('draws core presets as large tiles first, then the rest under Experiments', () => {
    const { container, getByRole } = render(GalleryView, {
      props: { presets: [preset('x'), preset('core', { status: 'core' }), preset('y', { tier: 'experiment' }), preset('pin', { pinned: true })] },
    });
    const core = getByRole('list', { name: 'Core' });
    expect([...core.querySelectorAll('.label')].map(label => label.textContent)).toEqual(['core', 'pin']);
    expect(container.querySelector('h2')?.textContent).toBe('Experiments');
    const rest = container.querySelector('ul.small');
    expect([...rest!.querySelectorAll('.label')].map(label => label.textContent)).toEqual(['x', 'y']);
  });

  it('leaves out the Experiments label when every preset is core', () => {
    const { container } = render(GalleryView, { props: { presets: [preset('a', { tier: 'core' })] } });
    expect(container.querySelector('ul.core')).toBeTruthy();
    expect(container.querySelector('h2')).toBeNull();
    expect(container.querySelector('.empty')).toBeNull();
  });
});
