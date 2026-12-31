import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createNode, createProject } from '../server/src/projectTemplate.js';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function projectsRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-project-template-'));
  roots.push(root);
  return root;
}

describe('project templates', () => {
  it('creates the documented deterministic project shape', () => {
    const directory = createProject(projectsRoot(), 'my-artwork');

    expect(fs.readdirSync(directory).sort()).toEqual([
      '.gitignore', 'AGENTS.md', 'assets', 'cascade.json', 'index.cascade', 'nodes', 'package.json', 'tsconfig.json',
    ]);
    expect(JSON.parse(fs.readFileSync(path.join(directory, 'cascade.json'), 'utf8'))).toEqual({ name: 'my-artwork' });
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
    // `expect.any(String)` was too loose to be a test: the bare name `cascade`
    // on npm belongs to an unrelated package, so a scaffolded project asking
    // for it by name would install a stranger's code. The dependency has to be
    // an alias onto the published scope, keeping `cascade/...` imports intact.
    //
    // Pinning the range as a literal here was the *same* mistake one layer
    // along: the template said `^0.2.0` while the CLI moved to 0.3.0, so a
    // freshly scaffolded project would have installed the previous release.
    // A literal expectation cannot catch that, because updating the test to
    // match is the easy way to make it pass. So the assertion is the property
    // that actually matters — **the range a scaffold asks for must include the
    // version that scaffolded it** — checked against this package's real
    // version rather than a copy of it.
    expect(manifest.devDependencies.typescript).toBe('^6.0.0');
    expect(manifest.devDependencies.cascade).toMatch(/^npm:@field\/cascade@/);

    const version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version as string;
    const [major, minor] = version.split('.');
    expect(manifest.devDependencies.cascade).toBe(`npm:@field/cascade@^${major}.${minor}.0`);
    expect(JSON.parse(fs.readFileSync(path.join(directory, 'tsconfig.json'), 'utf8')).compilerOptions).toMatchObject({
      module: 'ESNext',
      moduleResolution: 'Bundler',
    });
    const agentGuide = fs.readFileSync(path.join(directory, 'AGENTS.md'), 'utf8');
    expect(agentGuide).toContain('--host KURO --port 3030');
    expect(agentGuide).toContain('Do not start another Cascade process on an occupied port');
    expect(agentGuide).toContain('cascade help node --search "scatter dots over a shape"');
    expect(agentGuide.indexOf('Is there a node for this? Use it.')).toBeLessThan(agentGuide.indexOf('cascade piece'));
    expect(agentGuide).toContain('list in a few lines what you will reuse and what is missing');
    expect(agentGuide).toContain('Cascade Commons');
  });

  it('names only built-in nodes in the recipes', () => {
    const reference = fs.readFileSync('doc/NODE_REFERENCE.md', 'utf8');
    const guide = fs.readFileSync(path.join(createProject(projectsRoot(), 'recipes'), 'AGENTS.md'), 'utf8');
    for (const text of [guide, fs.readFileSync('doc/PROJECT_AUTHORING.md', 'utf8')]) {
      const recipes = text.split('### Recipes from existing nodes')[1]!.split(/\n##/)[0]!;
      const names = [...recipes.matchAll(/`((?:core|geo|image|pop|scene)\.[A-Z]\w*)`/g)].map((match) => match[1]!);
      expect(names.length).toBeGreaterThan(20);
      expect(names.filter((name) => !reference.includes(`### \`cascade.${name}\``))).toEqual([]);
    }
  });

  it('rejects path traversal and invalid project names', () => {
    const root = projectsRoot();
    expect(() => createProject(root, '../outside')).toThrow(/Project names/);
    expect(() => createProject(root, 'Uppercase')).toThrow(/Project names/);
  });

  it('creates a typed deterministic node module', () => {
    const project = createProject(projectsRoot(), 'nodes-test');
    const directory = createNode(project, 'Multiply');
    const source = fs.readFileSync(path.join(directory, 'index.ts'), 'utf8');

    expect(source).toContain('satisfies NodeDefinition');
    expect(source).toContain('NodeExecutionContext<typeof definition>');
    expect(source).not.toContain('node.in(');
    expect(() => createNode(project, '../escape')).toThrow(/Node names/);
  });
});
