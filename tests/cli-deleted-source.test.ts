/**
 * `cascade check` on a graph whose node file is gone from disk: when git still
 * has it, the warning carries a command that brings it back. Each case runs
 * the printed command in a shell and looks for the file.
 */
import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkProjectGraph } from '@/cli/projectRuntime';
import { REPO_LOCATING_GIT_ENV } from '../server/src/git';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const env = { ...process.env };
for (const name of REPO_LOCATING_GIT_ENV) delete env[name];

const source = (version: number) => `export const definition = { apiVersion: 1, version: ${version}, runsOn: 'portable', inputs: {}, outputs: { value: { kind: 'data', type: 'float' } } } as const;
export function execute(context) { context.outputs.value.set(1); }
`;

/** A project in a subfolder, with a space in its path, of a folder that may be a repository. */
function project(repository = true, module = 'project.Dial') {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-deleted-'));
  roots.push(repo);
  const root = path.join(repo, 'my sketches', 'one');
  const node = path.join(root, 'nodes', 'Dial');
  fs.mkdirSync(node, { recursive: true });
  fs.writeFileSync(path.join(node, 'index.ts'), source(1));
  fs.writeFileSync(path.join(node, 'helper.ts'), 'export const a = 1;\n');
  fs.mkdirSync(path.join(root, 'nodes', 'Other'));
  fs.writeFileSync(path.join(root, 'nodes', 'Other', 'index.ts'), source(1));
  const file = path.join(root, 'index.cascade');
  const document = { version: '0.2', nodes: [{ id: 'dial', module, props: {} }], connections: [] };
  fs.writeFileSync(file, JSON.stringify(document));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, env, stdio: 'pipe' });
  const commit = (message: string) => { git('add', '-A'); git('commit', '-qm', message); };
  if (repository) git('init', '-q');
  return {
    node, git, commit,
    index: path.join(node, 'index.ts'),
    helper: path.join(node, 'helper.ts'),
    /** Everything `check` says: warnings and the refusal. */
    async check(): Promise<string> {
      const said: string[] = [];
      vi.spyOn(console, 'warn').mockImplementation((...args) => { said.push(args.join(' ')); });
      await checkProjectGraph(file, document).catch((error: Error) => { said.push(error.message); });
      return said.join('\n');
    },
  };
}

function restore(said: string): void {
  const command = /to bring it back: (git .*)$/m.exec(said)?.[1];
  expect(command, said).toBeTruthy();
  execSync(command!.replace(/\. Only known legacy.*$/, ''), { cwd: os.tmpdir(), env, stdio: 'pipe' });
}

describe('cascade check on a deleted node file', () => {
  it('brings back a file deleted in the working tree only', async () => {
    const at = project();
    at.commit('nodes');
    fs.rmSync(at.index);
    restore(await at.check());
    expect(fs.readFileSync(at.index, 'utf8')).toBe(source(1));
    expect(await at.check()).not.toContain('bring it back');
  });

  it('brings back a staged deletion', async () => {
    const at = project();
    at.commit('nodes');
    at.git('rm', '-rq', '--', 'my sketches/one/nodes/Dial');
    restore(await at.check());
    expect(fs.existsSync(at.index)).toBe(true);
  });

  it('brings back a folder deleted in a commit, helpers as they last were, with later commits on top', async () => {
    const at = project();
    at.commit('nodes');
    fs.writeFileSync(at.helper, 'export const a = 2;\n');
    at.commit('helper only');
    fs.rmSync(at.node, { recursive: true });
    at.commit('delete');
    fs.writeFileSync(path.join(at.node, '..', 'Other', 'index.ts'), source(2));
    at.commit('later');
    restore(await at.check());
    expect(fs.readFileSync(at.index, 'utf8')).toBe(source(1));
    expect(fs.readFileSync(at.helper, 'utf8')).toBe('export const a = 2;\n');
  });

  it('brings back a deleted pinned version', async () => {
    const at = project(true, 'project.Dial@1');
    const pinned = `${at.node}@1`;
    fs.renameSync(at.node, pinned);
    at.commit('pin');
    fs.rmSync(pinned, { recursive: true });
    at.commit('delete');
    restore(await at.check());
    expect(fs.existsSync(path.join(pinned, 'index.ts'))).toBe(true);
  });

  it.each([['never committed', true], ['in a folder that is not a repository', false]])('says nothing of git for a file %s', async (_, repository) => {
    const at = project(repository);
    if (repository) {
      fs.rmSync(at.node, { recursive: true });
      at.commit('others');
    } else fs.rmSync(at.node, { recursive: true });
    const said = await at.check();
    expect(said).toContain('has no module file');
    expect(said).not.toMatch(/\bgit\b/);
  });
});
