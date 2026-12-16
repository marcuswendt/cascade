import { describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import {
  EDITOR_PANEL_ID,
  EDITOR_TIMELINE_ID,
  editorLayoutPlan,
  modeFromSearch,
  studioMode,
  urlWithMode,
} from '@/editor/editorMode';
import { publishedParameterGroups, publishedRange } from '@/editor/publishedRows';
import { editorProjectPanel } from '@cascade/contracts';

const studioGroups = [
  { id: 'g-graph', panelIds: ['graph-main'] },
  { id: 'g-timeline', panelIds: ['timeline-main'] },
  { id: 'g-viewer', panelIds: ['viewer-main'] },
  { id: 'g-log', panelIds: ['log-main', 'agent-main'] },
  { id: 'g-params', panelIds: ['inspector-main', 'definition-main'] },
];

describe('Editor mode: entering it', () => {
  it('reads ?mode=editor and nothing else', () => {
    expect(modeFromSearch('?mode=editor')).toBe('editor');
    expect(modeFromSearch('?graph=a.cascade&mode=editor')).toBe('editor');
    expect(modeFromSearch('?mode=studio')).toBe('studio');
    expect(modeFromSearch('')).toBe('studio');
  });

  it('writes the mode into the URL and takes it out again, keeping the rest', () => {
    const editor = urlWithMode('http://localhost:3030/?graph=pulse-volume.cascade', 'editor');
    expect(new URL(editor).searchParams.get('mode')).toBe('editor');
    expect(new URL(editor).searchParams.get('graph')).toBe('pulse-volume.cascade');
    expect(urlWithMode(editor, 'studio')).toBe('http://localhost:3030/?graph=pulse-volume.cascade');
  });
});

describe('Editor mode: layout selection', () => {
  it('keeps only the viewer group and puts the published parameters beside it', () => {
    const plan = editorLayoutPlan(studioGroups, { hasKeyframes: false });
    expect(plan.viewer).toBe('viewer-main');
    expect(plan.hide).toEqual(['g-graph', 'g-timeline', 'g-log', 'g-params']);
    expect(plan.add.map(panel => panel.id)).toEqual([EDITOR_PANEL_ID]);
    expect(plan.add[0]).toMatchObject({ type: 'editor', position: 'right', referencePanel: 'viewer-main', width: 360 });
  });

  it('stacks the panel under the viewer on a phone', () => {
    const plan = editorLayoutPlan(studioGroups, { hasKeyframes: false, narrow: true });
    expect(plan.add[0]).toMatchObject({ id: EDITOR_PANEL_ID, position: 'below', referencePanel: 'viewer-main' });
  });

  it('shows a timeline under the viewer only when something is keyed', () => {
    const plan = editorLayoutPlan(studioGroups, { hasKeyframes: true });
    expect(plan.add.find(panel => panel.id === EDITOR_TIMELINE_ID)).toMatchObject({ type: 'timeline', position: 'below', referencePanel: 'viewer-main' });
  });

  it('gives a graph that declares playback a transport, without the key sheet', () => {
    const timeline = (options: { hasKeyframes: boolean; playback?: boolean }) => editorLayoutPlan(studioGroups, options).add.find(panel => panel.id === EDITOR_TIMELINE_ID);
    expect(timeline({ hasKeyframes: false, playback: true })).toMatchObject({ type: 'timeline', position: 'below', height: 55 });
    expect(timeline({ hasKeyframes: true, playback: true })?.height).toBeUndefined();
    expect(timeline({ hasKeyframes: false })).toBeUndefined();
  });

  it("adds the graph's project panel under the parameters", () => {
    const plan = editorLayoutPlan(studioGroups, { hasKeyframes: false, projectPanel: 'PulseLook' });
    expect(plan.add[1]).toMatchObject({ type: 'project:PulseLook', referencePanel: EDITOR_PANEL_ID, params: { projectPanelName: 'PulseLook' } });
  });

  it('maps editor.panel to a Studio project panel only under panels/', () => {
    expect(editorProjectPanel({ module: 'panels/PulseLook/index.ts' })).toBe('PulseLook');
    expect(editorProjectPanel({ module: './panels/PulseLook' })).toBe('PulseLook');
    expect(editorProjectPanel({ module: 'editor/panel.ts' })).toBeUndefined();
    expect(editorProjectPanel(undefined)).toBeUndefined();
  });
});

describe('Editor mode: switching keeps state', () => {
  it('is a visibility change: exit shows exactly what entry hid and removes only what it added', () => {
    const plan = editorLayoutPlan(studioGroups, { hasKeyframes: true, projectPanel: 'PulseLook' });
    const visible = new Set(studioGroups.map(group => group.id));
    const panels = new Set(studioGroups.flatMap(group => group.panelIds));
    const before = { visible: [...visible], panels: [...panels] };
    // enter
    for (const id of plan.hide) visible.delete(id);
    for (const panel of plan.add) panels.add(panel.id);
    // no Studio panel was removed, so no store or component was rebuilt
    for (const id of before.panels) expect(panels.has(id)).toBe(true);
    // leave
    for (const id of plan.hide) visible.add(id);
    for (const panel of plan.add) panels.delete(panel.id);
    expect([...visible].sort()).toEqual([...before.visible].sort());
    expect([...panels].sort()).toEqual([...before.panels].sort());
  });

  it('holds the mode in one store', () => {
    studioMode.set('editor');
    expect(get(studioMode)).toBe('editor');
    studioMode.set('studio');
  });
});

describe('Editor mode: published-parameter rows', () => {
  it('orders groups as declared, then by first use, ungrouped last; rows by order', () => {
    const groups = publishedParameterGroups({
      id: 'pulse',
      groups: ['Shape', 'Colour'],
      parameters: [
        { id: 'loose', node: 'n', prop: 'loose' },
        { id: 'palette', node: 'n', prop: 'palette', group: 'Colour', order: 2 },
        { id: 'ground', node: 'n', prop: 'ground', group: 'Colour', order: 1 },
        { id: 'zoom', node: 'n', prop: 'zoom', group: 'Camera' },
        { id: 'op', node: 'n', prop: 'op', group: 'Shape' },
      ],
    });
    expect(groups.map(group => group.name)).toEqual(['Shape', 'Colour', 'Camera', '']);
    expect(groups[1].parameters.map(parameter => parameter.id)).toEqual(['ground', 'palette']);
  });

  it('narrows the range from the declaration and keeps the prop where unset', () => {
    expect(publishedRange({ id: 'z', node: 'n', prop: 'zoom', min: 0.5 }, { min: 0, max: 4, step: 0.1 })).toEqual({ min: 0.5, max: 4, step: 0.1 });
  });
});
