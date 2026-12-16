import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { prepareExport } from '@/cli/editorExport';
import { dropEdit } from '@/editor/panelBuilder';
import { ROUND_TRIP, shapeModule } from './panelBuilderFixture';

/**
 * The other half of the Build panel round trip (editor-panel-builder.test.ts drags these drops in the
 * panel and checks it saves this section): `cascade export` of the same graph ships it unchanged.
 * Node, not jsdom, because the export runs esbuild.
 */
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

describe('Build panel round trip through cascade export', () => {
  it('ships the tabs, folders and rows the drops wrote', async () => {
    const start: any = { id: 'e', ...ROUND_TRIP.editor, parameters: ROUND_TRIP.parameters };
    const editor: any = ROUND_TRIP.drops.reduce((section: any, step: any) => dropEdit(section, step.drag, step.at), start);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-builder-'));
    roots.push(root);
    fs.mkdirSync(path.join(root, 'nodes', 'Shape'), { recursive: true });
    fs.writeFileSync(path.join(root, 'nodes', 'Shape', 'index.ts'), shapeModule());
    fs.writeFileSync(path.join(root, 'g.cascade'), JSON.stringify({ version: '0.2', nodes: [{ id: 'shape', module: 'project.Shape' }], connections: [], editor }));
    const prepared = await prepareExport(path.join(root, 'g.cascade'));
    const shipped: any = prepared.document.editor!;
    expect(prepared.plan.warnings).toEqual([]);
    expect(shipped.folders).toEqual([{ group: 'Mist', toggle: 'fog' }]);
    expect(shipped.tabs).toEqual(['Main']);
    expect(shipped.parameters).toEqual(editor.parameters);
    expect(shipped.parameters.filter((item: any) => item.row === 'Pos').map((item: any) => item.id)).toEqual(['sx', 'sy']);
    expect(shipped.parameters.find((item: any) => item.id === 'fog')!.tab).toBe('Main');
  }, 60_000);
});
