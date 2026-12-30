import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomic, writeFileAtomicSync } from '../server/src/atomicWrite';
import { revisionOf } from '../server/src/graphSave';
import { ProjectRoot } from '../server/src/project';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

/** A project whose root holds a link to a graph kept in a derivative folder. */
function linkedProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-symlink-save-'));
  roots.push(root);
  fs.writeFileSync(path.join(root, 'cascade.json'), '{ "name": "linked" }\n');
  fs.mkdirSync(path.join(root, 'derivatives', 'brand'), { recursive: true });
  const target = path.join(root, 'derivatives', 'brand', 'brand.cascade');
  fs.writeFileSync(target, '{"version":"0.2","nodes":[]}\n');
  const link = path.join(root, '_scratch-brand.cascade');
  fs.symlinkSync(path.relative(root, target), link);
  return { root, target, link };
}

describe('saving a symlinked graph writes through the link', () => {
  it('writeFileAtomic keeps the link and changes the target', async () => {
    const { target, link } = linkedProject();
    await writeFileAtomic(link, '{"version":"0.2","nodes":[],"seed":1}\n');
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(target, 'utf8')).toContain('"seed":1');
    expect(fs.readdirSync(path.dirname(link)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('writeFileAtomicSync keeps the link too', () => {
    const { target, link } = linkedProject();
    writeFileAtomicSync(link, '{"seed":2}\n');
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(target, 'utf8')).toBe('{"seed":2}\n');
  });

  it("Studio's graph save (ProjectRoot.writeGraph) keeps the link", async () => {
    const { root, target, link } = linkedProject();
    await new ProjectRoot(root).writeGraph(path.basename(link), '{"seed":3}\n', revisionOf(fs.readFileSync(target, 'utf8')));
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(target, 'utf8')).toBe('{"seed":3}\n');
  });

  it('a file that does not exist yet is written as named', async () => {
    const { root } = linkedProject();
    const fresh = path.join(root, 'fresh.cascade');
    await writeFileAtomic(fresh, '{}\n');
    expect(fs.lstatSync(fresh).isFile()).toBe(true);
  });
});
