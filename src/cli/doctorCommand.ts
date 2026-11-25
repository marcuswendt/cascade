/**
 * `cascade doctor [project-directory] [--fix] [--json]`: what a headless run
 * in this project will find, checked before a render fails on it.
 *
 * - the declared Python environment (cascade.json "python"): there and
 *   current, or with `--fix` created/updated in `.cascade-cache/python/venv`;
 * - the interpreter stages will run under, and that it starts;
 * - ffmpeg (videos), the headless canvas (drawing nodes) and headless WebGPU
 *   (Dawn, for `gpu` nodes), which are optional and so only warnings.
 *
 * Exits 1 when something the project declares is not ready.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { provisionPythonEnv, pythonEnvStatus } from '../../server/src/pythonEnv.js';

export interface DoctorCheck {
  readonly name: string;
  readonly ok: boolean;
  /** A failed optional check is a warning and does not fail the command. */
  readonly optional?: boolean;
  readonly detail: string;
}

export const DOCTOR_USAGE = 'cascade doctor [project-directory] [--fix] [--json]';

export async function runDoctorCommand(args: string[]): Promise<void> {
  const fix = args.includes('--fix');
  const json = args.includes('--json');
  const root = path.resolve(args.slice(1).find((arg) => !arg.startsWith('-')) ?? '.');
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error(`${root} is not a directory`);
  const checks = await doctor(root, { fix, log: (line) => { if (!json) console.log(line); } });
  const ok = checks.every((check) => check.ok || check.optional);
  if (json) process.stdout.write(`${JSON.stringify({ project: root, ok, checks })}\n`);
  else for (const check of checks) console.log(`${check.ok ? 'ok  ' : check.optional ? 'warn' : 'FAIL'}  ${check.name}: ${check.detail}`);
  if (!ok) {
    // Under --json the envelope's error is what stderr said: say which check.
    if (json) console.error(checks.filter((check) => !check.ok && !check.optional).map((check) => `${check.name}: ${check.detail}`).join('\n'));
    process.exitCode = 1;
  }
}

export async function doctor(root: string, options: { fix?: boolean; log?: (line: string) => void } = {}): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];

  let env;
  try {
    env = pythonEnvStatus(root);
    if (env.declared && env.state !== 'current' && options.fix) env = await provisionPythonEnv(root, options.log);
    checks.push(env.state === 'none'
      ? { name: 'python environment', ok: true, detail: 'none declared (cascade.json "python": { "requirements": [...] } provisions one)' }
      : env.state === 'current'
        ? { name: 'python environment', ok: true, detail: `current, ${path.relative(root, env.directory)}` }
        : { name: 'python environment', ok: false, detail: `${env.state}: ${env.reason}. Run cascade doctor --fix` });
  } catch (error) {
    checks.push({ name: 'python environment', ok: false, detail: error instanceof Error ? error.message : String(error) });
  }

  if (hasStages(root)) {
    try {
      const { ProjectRoot } = await import('../../server/src/project.js');
      const { readStageConfig } = await import('../../server/src/stageRunner.js');
      const { stageSources } = await import('../../server/src/stageCache.js');
      const project = new ProjectRoot(root);
      const config = readStageConfig(project);
      const { python } = config;
      const version = await output(python, ['-c', 'import sys; print(sys.version.split()[0], sys.executable)'], root);
      checks.push({ name: 'stage interpreter', ok: true, detail: `Python ${version}` });
      // cloud-wall and cloud-volumes passed doctor and could not render: their
      // stages import numpy, nothing declares an environment, and the
      // interpreter they fall back to (system Python 3.9) has none.
      if (env?.state === 'none') {
        const sources = stageSources(project, config);
        const importer = sources.files().find((file) => importsModule(project.resolveMedia(file), 'numpy'));
        if (importer) {
          try {
            await output(python, ['-c', 'import numpy'], root);
            checks.push({ name: 'stage imports', ok: true, detail: `numpy (imported by ${importer}) loads in ${python}` });
          } catch {
            checks.push({
              name: 'stage imports',
              ok: false,
              detail: `${importer} imports numpy, which ${python} (Python ${version.split(' ')[0]}) does not have, and no environment is declared. `
                + 'Declare one in cascade.json ("python": { "requirements": ["numpy"] }) and run cascade doctor --fix, '
                + 'or point exec.stages.python at an interpreter that has it',
            });
          }
        }
      }
    } catch (error) {
      checks.push({ name: 'stage interpreter', ok: false, detail: error instanceof Error ? error.message : String(error) });
    }
  }

  const { hasFfmpeg } = await import('./encode.js');
  checks.push((await hasFfmpeg())
    ? { name: 'ffmpeg', ok: true, detail: 'on the PATH' }
    : { name: 'ffmpeg', ok: false, optional: true, detail: 'not on the PATH: --mp4 and cascade render videos need it (brew install ffmpeg)' });

  const { canvasAvailable, CANVAS_PACKAGE } = await import('./headlessCanvas.js');
  checks.push((await canvasAvailable())
    ? { name: 'headless canvas', ok: true, detail: CANVAS_PACKAGE }
    : { name: 'headless canvas', ok: false, optional: true, detail: `${CANVAS_PACKAGE} is not installed: drawing nodes cannot run headlessly (npm install ${CANVAS_PACKAGE})` });

  checks.push(await webgpuCheck());

  checks.push(keysCheck(root));

  return checks;
}

/** Key names every project may use; project and shared files add their own names. */
const KNOWN_KEYS = ['GOOGLE_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_MAPS_API_KEY', 'FAL_KEY'];

function envNames(file: string): string[] {
  try {
    return fs.readFileSync(file, 'utf8').split(/\r?\n/)
      .map((line) => /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*\S/.exec(line)?.[1])
      .filter((name): name is string => Boolean(name));
  } catch { return []; }
}

/**
 * Which API keys resolve and from where, names only, never a value. The rule is
 * shared by default: process env, then the project's .env (an override), then
 * the shared store (`$CASCADE_SHARED_ENV`, else ~/Documents/Cascade/commons/.env).
 * @field/cascade-kit/keys and its Python twin implement the same order.
 */
export function keysCheck(root: string, env: NodeJS.ProcessEnv = process.env): DoctorCheck {
  const shared = env.CASCADE_SHARED_ENV?.trim() || path.join(os.homedir(), 'Documents', 'Cascade', 'commons', '.env');
  const projectFile = path.join(root, '.env');
  const isStore = (() => { try { return fs.realpathSync(projectFile) === fs.realpathSync(shared); } catch { return false; } })();
  const project = new Set(isStore ? [] : envNames(projectFile));
  const store = new Set(envNames(shared));
  const names = [...new Set([...KNOWN_KEYS, ...project, ...store])];
  const rows = names.map((name) => {
    const source = env[name]?.trim() ? 'environment' : project.has(name) ? 'project .env' : store.has(name) ? 'shared store' : undefined;
    return { name, source };
  }).filter((row) => row.source || KNOWN_KEYS.includes(row.name));
  const detail = rows.map((row) => `${row.name} ${row.source ?? 'not set'}`).join('; ');
  return { name: 'api keys', ok: true, optional: true, detail: `${detail} (shared store: ${fs.existsSync(shared) ? shared : `${shared} missing`})` };
}

/** Acquire Dawn's device once, as a GPU node's first cook would, and say who renders. */
async function webgpuCheck(): Promise<DoctorCheck> {
  const { createDawnGpuHost } = await import('./headlessGpu.js');
  const host = createDawnGpuHost();
  try {
    await host.ensure();
    const { vendor, architecture, description } = host.adapterInfo;
    const adapter = [vendor, architecture].filter(Boolean).join(' ') || 'unnamed adapter';
    return { name: 'headless WebGPU', ok: true, detail: `Dawn (webgpu), ${adapter}${description ? `, ${description}` : ''}` };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { name: 'headless WebGPU', ok: false, optional: true, detail: `${message} GPU nodes (capabilities: ['gpu']) cannot run headlessly` };
  } finally {
    await host.dispose().catch(() => {});
  }
}

function hasStages(root: string): boolean {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'cascade.json'), 'utf8'));
    return Boolean(manifest?.exec?.stages);
  } catch {
    return false;
  }
}

/** Whether a Python file imports `module` at any depth (`import numpy as np`, `from numpy import …`). */
export function importsModule(file: string, module: string): boolean {
  let source: string;
  try { source = fs.readFileSync(file, 'utf8'); } catch { return false; }
  const name = module.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^\\s*(?:import\\s+(?:[\\w.]+\\s*(?:as\\s+\\w+)?\\s*,\\s*)*${name}\\b|from\\s+${name}(?:\\.|\\s))`, 'm').test(source);
}

function output(command: string, args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { cwd, timeout: 30_000 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${command} does not start: ${(stderr || error.message).trim().slice(-500)}`));
      else resolve(stdout.trim());
    });
  });
}
