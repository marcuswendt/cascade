#!/usr/bin/env node
/**
 * Does this checkout draw the same pictures as the last release? Developer-only.
 *
 *     npm run compare:pictures -- [--list <file>] [--against <version>] [--report <dir>] [--keep]
 *
 * Packs the checkout, installs that tarball and the published release each
 * fresh into its own temporary folder, cooks every graph with both and compares
 * every picture by name, size and decoded pixels. Both sides are fresh installs
 * made at the same moment, so they get the same versions of the libraries:
 * comparing with an old install shows the libraries' changes as Cascade's. (One
 * dependency range that differs between the two packages can still differ.)
 *
 *   --list <file>       graphs to cook, a JSON file outside this repository:
 *                       {"graphs":[{"project":"/abs/folder","graph":"path/in/project.cascade"}]}
 *                       Default: tests/fixtures/picture-set, five small synthetic
 *                       graphs: text and glow, film grain, a feedback loop, a
 *                       Switch, Subnet and Keyframes, and a lit 3D solid.
 *   --against <version> the release to compare with (default: npm's latest)
 *   --report <dir>      where report.json and the before/after pictures go; new
 *                       or empty, outside this repository (default: a new
 *                       temporary folder)
 *   --keep              keep the installs, project copies and cooked output
 *
 * A project is never cooked in place: each graph and side gets its own copy
 * (copy-on-write where the disk can), without node_modules (linked), .git,
 * .cascade, .cascade-cache, renders and out. A file in one of those folders
 * that the graph names is copied, and the project's Python environment linked.
 *
 * Exit status: 0 when every graph cooks on both sides and every picture
 * matches; 1 on a changed, missing or added picture, a graph that does not
 * cook, or one that gives no picture; 2 on a usage error or when the
 * comparison could not be made (a stale dist/, a failed install).
 *
 * A graph that is not repeatable shows up as changed: `cascade parity` tells.
 */
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { mtimes, staleDistMessage } from './package-freshness.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const DEFAULT_SET = path.join(ROOT, 'tests/fixtures/picture-set');
const PARALLEL_COOKS = 4;
const COOK_TIMEOUT_MS = 100_000;
const NOT_COPIED = new Set(['node_modules', '.git', '.cascade', '.cascade-cache', 'renders', 'out']);
const SIDES = ['before', 'after'];
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const run = promisify(execFile);

class UsageError extends Error {}

export function parseArgs(args) {
  const options = { keep: false };
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (flag === '--keep') { options.keep = true; continue; }
    if (!['--list', '--against', '--report'].includes(flag)) throw new UsageError(`unknown argument: ${flag}`);
    const value = args[++index];
    if (!value || value.startsWith('--')) throw new UsageError(`${flag} needs a value`);
    options[flag.slice(2)] = value;
  }
  if (options.against && !/^\w[\w.+-]*$/.test(options.against)) throw new UsageError(`--against is not a version: ${options.against}`);
  return options;
}

/** The real path of a file that may not exist yet, so a link cannot hide where it lands. */
function realish(file) {
  const full = path.resolve(file);
  if (fs.existsSync(full)) return fs.realpathSync(full);
  return path.join(realish(path.dirname(full)), path.basename(full));
}

function outsideRepository(flag, file) {
  const relative = path.relative(fs.realpathSync(ROOT), realish(file));
  if (relative === '' || !(relative.startsWith('..') || path.isAbsolute(relative))) {
    throw new UsageError(`${flag} must be outside the repository, which is public: ${file}`);
  }
}

/** The graphs to cook, each with a label that is also a unique file name. */
export function loadGraphs(listFile) {
  let entries;
  if (listFile) {
    outsideRepository('--list', listFile);
    try { entries = JSON.parse(fs.readFileSync(listFile, 'utf8')).graphs; } catch (error) {
      throw new UsageError(`--list ${listFile}: ${error.message}`);
    }
  } else {
    entries = fs.readdirSync(DEFAULT_SET).filter((name) => name.endsWith('.cascade')).sort()
      .map((graph) => ({ project: DEFAULT_SET, graph }));
  }
  if (!Array.isArray(entries) || !entries.length) throw new UsageError('the list has no graphs');
  const used = new Set();
  return entries.map(({ project, graph } = {}) => {
    if (typeof project !== 'string' || !path.isAbsolute(project) || typeof graph !== 'string') {
      throw new UsageError('each graph needs an absolute "project" and a "graph" path relative to it');
    }
    const inside = path.relative(project, path.resolve(project, graph));
    if (inside.startsWith('..') || path.isAbsolute(inside)) throw new UsageError(`graph is outside its project: ${graph}`);
    if (!fs.existsSync(path.join(project, graph))) throw new UsageError(`no such graph: ${path.join(project, graph)}`);
    const name = graph.replace(/\.cascade$/, '');
    const stem = (listFile ? `${path.basename(project)}/${name}` : name).replace(/[^\w.-]+/g, '_');
    let label = stem;
    for (let copy = 2; used.has(label); copy++) label = `${stem}-${copy}`;
    used.add(label);
    return { label, project, graph };
  });
}

/** Refuse a build older than its sources: it would compare yesterday's code and pass. */
function requireFreshDist() {
  const packages = staleDistMessage(ROOT);
  if (packages) throw new Error(packages);
  const built = mtimes(path.join(ROOT, 'dist/cli'), 'oldest');
  if (built === null || ['src', 'server/src'].some((folder) => mtimes(path.join(ROOT, folder), 'newest') > built)) {
    throw new Error('dist/cli is missing or older than src/ or server/src/: run `npm run build:cli` first');
  }
}

async function install(folder, spec) {
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ name: 'compare-pictures', private: true }));
  await run(npm, ['install', '--no-audit', '--no-fund', '--prefix', folder, spec], { cwd: folder, maxBuffer: 1 << 26 });
  const cli = path.join(folder, 'node_modules/@field/cascade/dist/cli/index.js');
  const { stdout } = await run(process.execPath, [cli, '--version']);
  return { cli, version: stdout.trim() };
}

/** Copy the project into `cell` and return the copied graph. Nothing is written to the source. */
export function copyProject({ project, graph }, cell) {
  const target = path.join(cell, path.basename(project));
  const clone = (from, to) => fs.cpSync(from, to, {
    recursive: true,
    dereference: true, // a kept link would lead a write back to the source
    mode: fs.constants.COPYFILE_FICLONE,
    filter: (file) => file === from || (!NOT_COPIED.has(path.basename(file)) && fs.existsSync(file)),
  });
  const link = (from, to) => {
    if (!fs.existsSync(from) || fs.existsSync(to)) return;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.symlinkSync(fs.realpathSync(from), to);
  };
  clone(project, target);
  // A project's Python imports its neighbour's stages (`../commons/runtime`, as runtime/node_cli.py
  // does), which sit beside the project, outside the copy: copy that folder beside the copy too.
  const commons = path.join(path.dirname(project), 'commons', 'runtime');
  if (fs.existsSync(commons)) clone(commons, path.join(path.dirname(target), 'commons', 'runtime'));
  link(path.join(project, 'node_modules'), path.join(target, 'node_modules'));
  link(path.join(project, '.cascade-cache/python/venv'), path.join(target, '.cascade-cache/python/venv'));

  // Inputs that live in a folder left out above, such as renders/_assets/type.ttf.
  const strings = (value) => (typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : []);
  for (const name of new Set(strings(JSON.parse(fs.readFileSync(path.join(project, graph), 'utf8'))))) {
    if (name.length > 1000 || name.includes('\0') || path.isAbsolute(name)) continue;
    const from = path.join(project, name);
    const to = path.join(target, name);
    if (path.relative(project, from).startsWith('..') || fs.existsSync(to)) continue;
    // Every string in the graph is tried, descriptions included: a long one is no path, and
    // statSync throws ENAMETOOLONG on it (existsSync answers false instead).
    if (fs.existsSync(from) && fs.statSync(from).isFile()) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to, fs.constants.COPYFILE_FICLONE);
    }
  }

  // Node folders of a neighbouring project (cascade.json nodes.from), which Cascade only reads.
  const settings = path.join(project, 'cascade.json');
  const from = fs.existsSync(settings) ? JSON.parse(fs.readFileSync(settings, 'utf8')).nodes?.from : undefined;
  for (const source of [from ?? []].flat()) {
    if (typeof source !== 'string' || path.isAbsolute(source)) continue;
    const to = path.resolve(target, source);
    if (path.dirname(to) === cell) link(path.resolve(project, source), to);
  }
  return path.join(target, graph);
}

/** One cook in its own process, with only the environment a cook needs. */
function cook(cli, file, out) {
  const env = {
    PATH: [path.dirname(process.execPath), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter),
    HOME: os.homedir(), PYTHONDONTWRITEBYTECODE: '1', CASCADE_STAGE_CACHE: 'off',
  };
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, 'run', file, '--out', out, '--no-cache', '--json', '--timeout', String(COOK_TIMEOUT_MS)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-2000); });
    child.on('error', (error) => resolve(error.message));
    child.on('close', (code) => {
      let envelope;
      try { envelope = JSON.parse(stdout); } catch { /* reported below */ }
      if (code === 0 && envelope?.ok) resolve(null);
      else resolve((envelope?.error?.message || stderr.trim() || `exit ${code}`).slice(0, 500));
    });
  });
}

/** Picture files under a folder, relative; live.png is Studio's running preview, not an output. */
function pictures(folder) {
  if (!fs.existsSync(folder)) return [];
  return fs.readdirSync(folder, { recursive: true }).map(String)
    .filter((file) => /\.(png|jpe?g|webp|tiff?)$/i.test(file) && path.basename(file) !== 'live.png').sort();
}

const open = (file) => sharp(file, { limitInputPixels: false, animated: true });

async function decode(file, deep) {
  const image = open(file).ensureAlpha();
  // sharp gives 8 bits unless told otherwise, which would hide a change in a 16-bit file.
  return (deep ? image.toColourspace('rgb16').raw({ depth: 'ushort' }) : image.raw()).toBuffer({ resolveWithObject: true });
}

/** null when the pictures match, else what differs. */
export async function comparePicture(before, after) {
  if (fs.readFileSync(before).equals(fs.readFileSync(after))) return null;
  const depths = (await Promise.all([before, after].map((file) => open(file).metadata()))).map((data) => data.depth);
  if (depths[0] !== depths[1]) return { change: 'depth', before: depths[0], after: depths[1] };
  const deep = depths[0] !== 'uchar';
  const [a, b] = await Promise.all([decode(before, deep), decode(after, deep)]);
  const size = ({ info }) => `${info.width}x${info.height}`;
  if (size(a) !== size(b)) return { change: 'size', before: size(a), after: size(b) };
  const values = ({ data }) => (deep ? new Uint16Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)) : data);
  const [left, right] = [values(a), values(b)];
  const { channels } = a.info;
  if (channels !== b.info.channels) return { change: 'channels', before: channels, after: b.info.channels };
  let pixels = 0;
  let maxDelta = 0;
  for (let pixel = 0; pixel < left.length; pixel += channels) {
    let worst = 0;
    for (let channel = 0; channel < channels; channel++) worst = Math.max(worst, Math.abs(left[pixel + channel] - right[pixel + channel]));
    if (worst) pixels++;
    if (worst > maxDelta) maxDelta = worst;
  }
  return pixels ? { change: 'pixels', pixels, of: left.length / channels, maxDelta } : null;
}

/** Compare two output folders; each difference leaves its pair in `report` as PNG. */
export async function compareFolders(label, folders, report) {
  const lists = SIDES.map((side) => pictures(folders[side]));
  const names = [...new Set(lists.flat())].sort();
  const changes = [];
  for (const picture of names) {
    const present = SIDES.filter((_, index) => lists[index].includes(picture));
    const change = present.length === 2
      ? await comparePicture(path.join(folders.before, picture), path.join(folders.after, picture))
      : { change: present[0] === 'before' ? 'missing' : 'added' };
    if (!change) continue;
    const pair = {};
    for (const side of present) {
      pair[side] = path.join(report, `${label}__${picture.replace(/[^\w.-]+/g, '_')}.${side}.png`);
      await sharp(path.join(folders[side], picture), { limitInputPixels: false }).png().toFile(pair[side]);
    }
    changes.push({ picture, ...change, pair });
  }
  return { pictures: names.length, changes };
}

const describe = (change) => change.change === 'pixels'
  ? `${change.picture} ${change.pixels} of ${change.of} px, max delta ${change.maxDelta}`
  : `${change.picture} ${change.change}${change.before === undefined ? '' : ` ${change.before} -> ${change.after}`}`;

async function main() {
  const started = Date.now();
  const seconds = (from) => Number(((Date.now() - from) / 1000).toFixed(1));
  const options = parseArgs(process.argv.slice(2));
  const graphs = loadGraphs(options.list);
  if (options.report) {
    outsideRepository('--report', options.report);
    if (fs.existsSync(options.report) && fs.readdirSync(options.report).length) throw new UsageError(`--report folder is not empty: ${options.report}`);
  }
  requireFreshDist();
  const against = options.against ?? (await run(npm, ['view', '@field/cascade', 'dist-tags.latest'], { cwd: os.tmpdir() })).stdout.trim();
  if (!against) throw new Error('npm gave no latest version; name one with --against');

  const temp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cascade-compare-'));
  try {
    let mark = Date.now();
    const packed = JSON.parse((await run(npm, ['pack', '--ignore-scripts', '--json', '--pack-destination', temp], { cwd: ROOT, maxBuffer: 1 << 26 })).stdout);
    const { filename } = Object.values(packed)[0];
    const [before, after] = await Promise.all([
      install(path.join(temp, 'install-before'), `@field/cascade@${against}`),
      install(path.join(temp, 'install-after'), path.join(temp, path.basename(filename))),
    ]);
    const sides = { before, after };
    const installSeconds = seconds(mark);
    console.log(`before: ${before.version} (npm)  after: ${after.version} (this checkout)  installed in ${installSeconds} s`);

    const report = options.report ? path.resolve(options.report) : fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-pictures-'));
    fs.mkdirSync(report, { recursive: true });
    mark = Date.now();
    const rows = graphs.map(({ label }) => ({ graph: label, errors: {}, pictures: 0, changes: [], ok: false }));
    const waiting = graphs.map(() => SIDES.length);
    const jobs = graphs.flatMap((_, index) => SIDES.map((side) => ({ index, side })));
    const finish = async (index) => {
      const row = rows[index];
      const cell = path.join(temp, 'cook', String(index));
      if (!Object.keys(row.errors).length) {
        const folders = Object.fromEntries(SIDES.map((side) => [side, path.join(cell, side, 'pictures')]));
        Object.assign(row, await compareFolders(row.graph, folders, report));
      }
      row.ok = !Object.keys(row.errors).length && row.pictures > 0 && !row.changes.length;
      if (!options.keep) fs.rmSync(cell, { recursive: true, force: true });
      const problems = [
        ...Object.entries(row.errors).map(([side, message]) => `did not cook ${side}: ${message.split('\n')[0]}`),
        ...row.changes.map(describe),
      ];
      if (!row.ok && !problems.length) problems.push('gave no picture to compare');
      console.log(`${row.ok ? 'same   ' : 'CHANGED'} ${row.graph}  ${row.pictures} picture${row.pictures === 1 ? '' : 's'}${problems.length ? `  ${problems.join('; ')}` : ''}`);
    };
    await Promise.all(Array.from({ length: PARALLEL_COOKS }, async () => {
      for (let job = jobs.shift(); job; job = jobs.shift()) {
        const { index, side } = job;
        const cell = path.join(temp, 'cook', String(index), side);
        fs.mkdirSync(path.join(cell, 'project'), { recursive: true });
        let error;
        try {
          error = await cook(sides[side].cli, copyProject(graphs[index], path.join(cell, 'project')), path.join(cell, 'pictures'));
        } catch (failure) { error = failure.message; }
        if (error) rows[index].errors[side] = error;
        if (--waiting[index] === 0) await finish(index);
      }
    }));

    const cooked = Object.fromEntries(SIDES.map((side) => [side, rows.filter((row) => !row.errors[side]).length]));
    const summary = {
      ok: rows.every((row) => row.ok),
      before: before.version, after: after.version,
      graphs: rows.length, cooked,
      pictures: rows.reduce((total, row) => total + row.pictures, 0),
      changed: rows.reduce((total, row) => total + row.changes.length, 0),
      installSeconds, cookSeconds: seconds(mark), seconds: seconds(started),
    };
    fs.writeFileSync(path.join(report, 'report.json'), `${JSON.stringify({ ...summary, results: rows }, null, 2)}\n`);
    console.log(`${summary.ok ? 'all pictures match' : 'NOT the same'}: ${summary.graphs} graphs (${cooked.before} cooked before, ${cooked.after} after), ${summary.pictures} pictures, ${summary.changed} changed, in ${summary.seconds} s (install ${installSeconds} s, cook ${summary.cookSeconds} s)`);
    console.log(`report: ${report}`);
    if (options.keep) console.log(`kept: ${temp}`);
    return summary.ok ? 0 : 1;
  } finally {
    if (!options.keep) fs.rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === import.meta.filename) {
  try {
    process.exitCode = await main();
  } catch (error) {
    console.error(`compare-pictures: ${error.message}`);
    if (error instanceof UsageError) console.error('usage: npm run compare:pictures -- [--list <file>] [--against <version>] [--report <dir>] [--keep]');
    process.exitCode = 2;
  }
}
