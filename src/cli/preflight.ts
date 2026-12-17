/**
 * What a graph needs that no node will tell it until it cooks: the files its
 * nodes read, the keys its paid nodes spend, the WebGL2 context a headless run
 * does not have, the Python environment its stages run in, and values outside
 * the range a node declares. Checked from the definitions and the document
 * alone, in milliseconds, by `cascade check` and at the start of `cascade run`
 * (before a single node cooks). A graph that cannot run says so at once,
 * instead of after the 25 seconds of upstream nodes that come first.
 *
 * Nothing here cooks, reads a file's contents or calls the network.
 */
import fs from 'node:fs';
import { projectRootOf } from '../../server/src/derivatives.js';
import path from 'node:path';
import type { NodeDefinition } from '../../packages/contracts/src/index.js';
import { builtinNodeRegistration } from '../../packages/runtime/src/builtins/index.js';
import { KEY_NAMES } from '../../packages/runtime/src/builtins/gen/model.js';
import type { DefinitionNodeRegistration } from '../../packages/runtime/src/types.js';
import { PathSafetyError, ProjectRoot } from '../../server/src/project.js';
import { pythonEnvStatus } from '../../server/src/pythonEnv.js';
import { keySource, sharedEnvFile } from './keyResolution.js';

export interface PreflightIssue {
  /** `file-missing`, `file-outside`, `file-absolute`, `out-of-range`, `webgl2`, `missing-key`, `python-env`. */
  readonly code: string;
  readonly node: string;
  readonly message: string;
  /** Warnings are printed; errors stop the run. */
  readonly severity: 'error' | 'warning';
}

/** What the host running the graph has. A headless `cascade run` has no WebGL2 (yet). */
export interface PreflightHost {
  readonly webgl2: boolean;
  readonly env?: NodeJS.ProcessEnv;
}

const HEADLESS_HOST: PreflightHost = { webgl2: false };

interface DocumentNode {
  id?: unknown;
  module?: unknown;
  type?: unknown;
  props?: Record<string, unknown>;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * A stored prop's plain value, or `undefined` when it is bound to an expression
 * or keyframes (its value is then not known without cooking).
 */
function plainValue(stored: unknown): unknown {
  if (isObject(stored) && 'value' in stored && ('expression' in stored || 'channel' in stored)) {
    return stored.expression || stored.channel ? undefined : stored.value;
  }
  return stored;
}

const label = (node: DocumentNode, module: string) => `node "${String(node.id)}" (${module})`;

/** The first dot-separated name that resolves is enough: `A|B` is either. */
function keyIssue(node: DocumentNode, module: string, names: string, root: string, env: NodeJS.ProcessEnv): PreflightIssue | undefined {
  if (keySource(names, root, env)) return undefined;
  const list = names.split('|').map((name) => name.trim()).filter(Boolean);
  return {
    code: 'missing-key', node: String(node.id), severity: 'error',
    message: `${label(node, module)} needs ${list.join(' or ')}, and none is set: not in the environment, ${path.join(root, '.env')} or the shared store (${sharedEnvFile(env)}). `
      + 'Add it to one of those (names only are ever printed), or switch the node to a free provider.',
  };
}

function rangeIssues(node: DocumentNode, module: string, definition: NodeDefinition): PreflightIssue[] {
  const issues: PreflightIssue[] = [];
  for (const [name, stored] of Object.entries(node.props ?? {})) {
    const prop = (definition.props as Record<string, { type?: string; min?: number; max?: number }> | undefined)?.[name];
    if (!prop || (prop.min === undefined && prop.max === undefined)) continue;
    const value = plainValue(stored);
    const parts = typeof value === 'number' ? [value] : Array.isArray(value) && value.every((item) => typeof item === 'number') ? value as number[] : [];
    const bad = parts.find((part) => (prop.min !== undefined && part < prop.min) || (prop.max !== undefined && part > prop.max));
    if (bad === undefined) continue;
    const range = prop.min !== undefined && prop.max !== undefined ? `${prop.min} to ${prop.max}` : prop.min !== undefined ? `at least ${prop.min}` : `at most ${prop.max}`;
    issues.push({
      // A warning: min and max are Inspector slider hints and the runtime never enforced them,
      // so graphs that run today (a 24x Transform scale) must keep running.
      code: 'out-of-range', node: String(node.id), severity: 'warning',
      message: `${label(node, module)} prop "${name}" is ${JSON.stringify(value)}; ${bad} is outside the declared range (${range}). It runs, but the Inspector slider stops at the range.`,
    });
  }
  return issues;
}

function fileIssues(node: DocumentNode, module: string, definition: NodeDefinition, project: ProjectRoot | undefined, root: string): PreflightIssue[] {
  const issues: PreflightIssue[] = [];
  for (const [name, prop] of Object.entries(definition.props ?? {})) {
    if (!(prop as { file?: boolean }).file) continue;
    const value = plainValue(node.props?.[name]);
    if (typeof value !== 'string' || !value.trim()) continue;
    // A URL, or a file an earlier node writes into the run's own cache.
    if (/^[a-z][a-z0-9+.-]*:/i.test(value) && !path.isAbsolute(value)) continue;
    if (value.replace(/^\.?\//, '').startsWith('.cascade-cache/')) continue;
    const where = `${label(node, module)} prop "${name}"`;
    if (path.isAbsolute(value)) {
      issues.push(fs.existsSync(value)
        ? {
          code: 'file-absolute', node: String(node.id), severity: 'warning',
          message: `${where} is the absolute path ${value}: it runs here, but Studio refuses paths outside the project and the graph breaks on any other machine. Copy the file into the project and use a relative path.`,
        }
        : { code: 'file-missing', node: String(node.id), severity: 'error', message: `${where} names ${value}, which does not exist.` });
      continue;
    }
    let full: string;
    try { full = project ? project.resolveMedia(value) : path.resolve(root, value); }
    catch (error) {
      if (!(error instanceof PathSafetyError)) throw error;
      issues.push({
        code: 'file-outside', node: String(node.id), severity: 'error',
        message: `${where} names ${value}, which is outside the project. Copy it in, or list its folder under "reads" in cascade.json.`,
      });
      continue;
    }
    if (!fs.existsSync(full)) {
      issues.push({ code: 'file-missing', node: String(node.id), severity: 'error', message: `${where} names ${value}, which does not exist (looked for ${full}).` });
    }
  }
  return issues;
}

/** Every problem the document and the definitions show, errors and warnings, without cooking anything. */
export function preflightIssues(
  root: string,
  document: { nodes?: unknown },
  registrations: readonly DefinitionNodeRegistration[],
  host: PreflightHost = HEADLESS_HOST,
): PreflightIssue[] {
  const env = host.env ?? process.env;
  const nodes = (Array.isArray(document.nodes) ? document.nodes : []).filter(isObject) as DocumentNode[];
  const byModule = new Map(registrations.map((registration) => [registration.moduleId, registration.definition]));
  const definitionOf = (module: string): NodeDefinition | undefined => byModule.get(module) ?? builtinNodeRegistration(module)?.definition;
  let project: ProjectRoot | undefined;
  try { project = new ProjectRoot(root); } catch { project = undefined; }

  const issues: PreflightIssue[] = [];
  const keysSeen = new Set<string>();
  let projectNodes = 0;
  for (const node of nodes) {
    const module = typeof node.module === 'string' ? node.module : typeof node.type === 'string' ? node.type : '';
    if (module.startsWith('project.')) projectNodes += 1;
    const definition = definitionOf(module);
    if (!definition) continue;
    issues.push(...fileIssues(node, module, definition, project, root), ...rangeIssues(node, module, definition));
    if (definition.requires?.includes('webgl2') && !host.webgl2) {
      issues.push({
        code: 'webgl2', node: String(node.id), severity: 'error',
        message: `${label(node, module)} needs a WebGL2 context, and a headless cascade run has none. Cook it in Studio (cascade open), or use a node that draws without WebGL2.`,
      });
    }
    const wanted = [...(definition.keys ?? [])];
    // The Model node spends money only when switched on with a real provider.
    if (module === 'cascade.gen.Model') {
      const provider = plainValue(node.props?.provider);
      const enabled = plainValue(node.props?.enabled);
      const names = typeof provider === 'string' ? KEY_NAMES[provider] : undefined;
      if (enabled === true && names) wanted.push(names.join('|'));
    }
    for (const names of wanted) {
      const issue = keyIssue(node, module, names, root, env);
      const signature = `${node.id}\u0000${names}`;
      if (issue && !keysSeen.has(signature)) { keysSeen.add(signature); issues.push(issue); }
    }
  }
  // Only a project node can run a Python stage; a stale or missing environment
  // fails the first one after everything upstream has cooked.
  if (projectNodes > 0) {
    try {
      const status = pythonEnvStatus(root);
      if (status.declared && status.state !== 'current') {
        issues.push({
          code: 'python-env', node: '', severity: 'error',
          message: `The Python environment cascade.json declares is ${status.state}${'reason' in status && status.reason ? ` (${status.reason})` : ''}. Run \`cascade doctor --fix\` to build it.`,
        });
      }
    } catch { /* an unreadable cascade.json is reported where it is read */ }
  }
  return issues;
}

/** Print the warnings; throw one error naming every problem when there are any errors. */
export function assertPreflight(
  file: string,
  document: { nodes?: unknown },
  registrations: readonly DefinitionNodeRegistration[],
  host: PreflightHost = HEADLESS_HOST,
): void {
  const issues = preflightIssues(projectRootOf(path.resolve(file)), document, registrations, host);
  for (const issue of issues.filter((item) => item.severity === 'warning')) console.warn(issue.message);
  const errors = issues.filter((item) => item.severity === 'error');
  if (!errors.length) return;
  throw new Error([
    `${errors.length === 1 ? 'This graph cannot run' : `This graph cannot run: ${errors.length} problems`} (nothing was cooked):`,
    ...errors.map((item) => `  [${item.code}] ${item.message}`),
  ].join('\n'));
}
