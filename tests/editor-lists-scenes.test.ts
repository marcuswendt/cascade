import { describe, expect, it } from 'vitest';
import { validateEditorKeys, type CascadeDocument } from '../packages/contracts/src/index';
import { applyScene, createScene, publishedValues, selectEditorSubgraph, setPublishedValues, validateEditor } from '../packages/runtime/src/editor/index';

const items = (...names: string[]) => JSON.stringify(names.map(name => ({ id: name })));

function document(parameters: object[] = [{ id: 'size', node: 'draw', prop: 'size' }]): CascadeDocument {
  return {
    version: 1,
    nodes: [
      { id: 'draw', module: 'project.draw', props: { size: 1 } },
      { id: 'source', module: 'project.source', props: { objects: items('a') } },
    ],
    connections: [],
    editor: {
      id: 'e', parameters, outputs: [{ id: 'o', node: 'draw', port: 'image', format: 'png' }],
      presets: [{ id: 'p', label: 'P', values: { objects: [] } }],
      lists: [{ id: 'objects', label: 'Objects', node: 'source', prop: 'objects', fields: [{ key: 'id', control: 'text' }] }],
    },
  } as unknown as CascadeDocument;
}

const stored = (doc: CascadeDocument) => (doc.nodes[1] as unknown as { props: { objects: string } }).props.objects;

describe('scenes carry editor lists', () => {
  it('saves the items and puts them back, as a saved version or a handed-over session does', () => {
    const edited = setPublishedValues(document(), { 'list:objects': items('a', 'b') });
    const scene = createScene(edited);
    expect(scene.values).toEqual({ size: 1, 'list:objects': items('a', 'b') });
    const applied = applyScene(document(), scene);
    expect(applied.warnings).toEqual([]);
    expect(stored(applied.document)).toBe(items('a', 'b'));
  });

  it('carries a prop that is also published once, under the parameter', () => {
    const doc = document([{ id: 'things', node: 'source', prop: 'objects', control: 'textarea' }]);
    expect(publishedValues(doc)).toEqual({ things: items('a') });
  });

  it('ships the node a list edits, and reports one that is missing', () => {
    expect([...selectEditorSubgraph(document())].sort()).toEqual(['draw', 'source']);
    expect(validateEditor(document())).toEqual([]);
    const missing = { ...document(), nodes: document().nodes.slice(0, 1) };
    expect(validateEditor(missing).map(issue => issue.code)).toContain('editor/list-node');
  });

  it('checks a field\'s visibleWhen by the same rules as a parameter\'s', () => {
    const codes = (visibleWhen: object) => validateEditorKeys({ id: 'e', lists: [{ id: 'l', node: 'n', prop: 'p', fields: [{ key: 'a', control: 'number' }, { key: 'b', control: 'text', visibleWhen }] }] } as never).map(issue => issue.code);
    expect(codes({ any: [{ param: 'a', gt: 1 }, { param: 'a', equals: 0 }] })).toEqual([]);
    expect(codes({ param: 'a', gt: 'x' })).toEqual(['lists/visible-when']);
  });
});
