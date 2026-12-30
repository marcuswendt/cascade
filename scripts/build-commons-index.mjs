/**
 * Generates `src/cli/commonsIndex.json`: name, label, description, category and
 * tags of every node in the public Cascade Commons, so `cascade help node
 * --search` can point at a shared node in a project that has not added it.
 *
 * Always reads a fresh clone of the public repository, never a local checkout:
 * a working copy can hold untracked, private nodes, and this file is published.
 *
 * `--check` compares instead of writing. It runs in `npm run check:pack`, so a
 * release cannot ship a stale index; without network it warns and passes.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { COMMONS_URL } from '../src/cli/commonsNodes.ts';
import { moduleDefinitions } from '../src/cli/projectRuntime.ts';

const check = process.argv.includes('--check');
const target = resolve(import.meta.dirname, '..', 'src', 'cli', 'commonsIndex.json');
const temporary = realpathSync(mkdtempSync(join(tmpdir(), 'cascade-commons-index-')));

async function build() {
  const clone = join(temporary, 'commons');
  try {
    execFileSync('git', ['clone', '--quiet', '--depth', '1', COMMONS_URL, clone], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  } catch (error) {
    if (!check) throw error;
    console.warn(`[commons-index] NOT CHECKED: could not clone ${COMMONS_URL} (${String(error.stderr ?? error.message).trim().split('\n').at(-1)})`);
    return undefined;
  }
  const names = readdirSync(join(clone, 'nodes'), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  const definitions = await moduleDefinitions(join(clone, 'index.cascade'), names.map((name) => `project.${name}`));
  const nodes = names.map((name) => {
    const definition = definitions.get(`project.${name}`);
    if (!definition?.description || !definition.category) throw new Error(`[commons-index] ${name} has no readable description and category`);
    const python = readFileSync(join(clone, 'nodes', name, 'index.ts'), 'utf8').includes("'cascade/stage'");
    return { name, label: definition.label ?? name, description: definition.description, category: definition.category, tags: definition.tags ?? [], python };
  });
  return { text: `{ "nodes": [\n${nodes.map((node) => `  ${JSON.stringify(node)}`).join(',\n')}\n] }\n`, count: nodes.length };
}

try {
  const built = await build();
  if (built && !check) {
    writeFileSync(target, built.text);
    console.log(`[commons-index] ${built.count} nodes, ${built.text.length} chars`);
  } else if (built && readFileSync(target, 'utf8') !== built.text) {
    console.error('[commons-index] src/cli/commonsIndex.json is stale: run `npm run build:commons-index`, commit it and rebuild.');
    process.exitCode = 1;
  } else if (built) console.log(`[commons-index] current (${built.count} nodes)`);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
