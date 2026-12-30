/**
 * A node source file the graph needs, gone from disk but still in git: say so,
 * with the command that brings it back. Reports only; nothing is restored.
 * Anything git cannot answer (no repository, never committed, no git) is null.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { REPO_LOCATING_GIT_ENV } from '../../server/src/git.js';

const run = promisify(execFile);

/** The first of `files` git still has, as a sentence to append to the diagnostic. */
export async function deletedSourceHint(files: readonly string[]): Promise<string | null> {
  for (const file of new Set(files)) {
    const command = await restoreCommand(file);
    if (command) return `It was deleted from disk but git still has it; to bring it back: ${command}`;
  }
  return null;
}

async function restoreCommand(file: string): Promise<string | null> {
  if (existsSync(file)) return null;
  // A node whose whole folder is gone comes back with its helpers.
  const folder = path.dirname(file);
  const lost = path.basename(file) === 'index.ts' && !existsSync(folder) ? folder : file;
  let from = path.dirname(lost);
  while (!existsSync(from) && from !== path.dirname(from)) from = path.dirname(from);
  const name = path.relative(from, file).split(path.sep).join('/');

  const env = { ...process.env };
  for (const key of REPO_LOCATING_GIT_ENV) delete env[key];
  const git = async (...args: string[]) =>
    (await run('git', ['--literal-pathspecs', ...args], { cwd: from, env, timeout: 5000 })).stdout.trim();
  const has = (revision: string) => git('cat-file', '-e', `${revision}:./${name}`).then(() => true, () => false);

  try {
    let source: string[] | null = null;
    if (await git('ls-files', '--', name)) source = [];
    else if (await has('HEAD')) source = ['--source=HEAD'];
    else {
      // The commit that deleted it does not have it: its parent does.
      const deletion = await git('log', '-1', '--format=%H', '--diff-filter=D', '--', name);
      // A deletion made by a merge is in no commit's own diff: take the last commit that wrote the file.
      const parent = deletion && await git('rev-parse', '--short', '--verify', `${deletion}^`).catch(() => '');
      const commit = parent && await has(parent) ? parent : await git('log', '-1', '--format=%h', '--diff-filter=d', '--', name);
      if (commit && await has(commit)) source = [`--source=${commit}`];
    }
    if (!source) return null;
    const target = path.relative(from, lost).split(path.sep).join('/');
    return ['git', ...(/[*?[\\]/.test(target) ? ['--literal-pathspecs'] : []), '-C', from, 'restore', ...source, '--', target].map(quoted).join(' ');
  } catch {
    return null;
  }
}

function quoted(word: string): string {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`;
}
