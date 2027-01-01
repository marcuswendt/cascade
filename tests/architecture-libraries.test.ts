/**
 * The library boundary gate. Each node library (src/nodes/<library>/, and its
 * runtime half packages/runtime/src/builtins/<library>/) has a manifest,
 * `library.json`, naming the other libraries it may depend on. A library file
 * may import its own library, core, and the libraries its manifest declares;
 * shared platform code (contracts, the engine, Graph/Node, definition/, utils,
 * types) belongs to no library and is open to all.
 *
 * KNOWN_LIBRARY_VIOLATIONS is a ratchet like the commons lint allowlist: empty
 * is the goal. Fix the import (move shared code down to src/utils or the
 * contracts) rather than adding to it; every entry needs a reason.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { importGraph } from '../scripts/architecture.mjs';
import { builtinNodeRegistrations } from '../packages/runtime/src/builtins/index';
import { OPTIONAL_LIBRARIES, STANDARD_LIBRARIES, libraryOfModule } from '../packages/runtime/src/libraries';

interface Manifest {
  name: string;
  version: string;
  dependsOn: string[];
  changelog: { file: string; section: string };
}

/** `from -> to` with the reason it is allowed. Empty on 2026-11-26. */
const KNOWN_LIBRARY_VIOLATIONS: Record<string, string> = {};

const root = path.resolve(__dirname, '..');
const nodesDir = path.join(root, 'src/nodes');
const manifests = new Map<string, Manifest>();
for (const entry of fs.readdirSync(nodesDir, { withFileTypes: true })) {
  const file = path.join(nodesDir, entry.name, 'library.json');
  if (entry.isDirectory() && fs.existsSync(file)) manifests.set(entry.name, JSON.parse(fs.readFileSync(file, 'utf8')));
}

// Optional libraries (video, audio, anim) are runtime-only: their manifest sits
// beside their built-ins, not in src/nodes.
const builtinsDir = path.join(root, 'packages/runtime/src/builtins');
const optionalManifests = new Map<string, Manifest>();
for (const name of OPTIONAL_LIBRARIES) {
  const file = path.join(builtinsDir, name, 'library.json');
  if (fs.existsSync(file)) optionalManifests.set(name, JSON.parse(fs.readFileSync(file, 'utf8')));
}
const manifestOf = (name: string): Manifest | undefined => manifests.get(name) ?? optionalManifests.get(name);

const libraryOfFile = (file: string): string | null => {
  const match = /^src\/nodes\/([a-z]+)\//.exec(file) ?? /^packages\/runtime\/src\/builtins\/([a-z]+)\//.exec(file);
  return match && (manifests.has(match[1]!) || optionalManifests.has(match[1]!) || (STANDARD_LIBRARIES as readonly string[]).includes(match[1]!)) ? match[1]! : null;
};

function boundaryViolations(): string[] {
  const found: string[] = [];
  for (const [from, { files }] of importGraph() as Map<string, { files: string[] }>) {
    const owner = libraryOfFile(from);
    if (!owner) continue;
    const allowed = new Set([owner, 'core', ...(manifestOf(owner)?.dependsOn ?? [])]);
    for (const to of files) {
      const target = libraryOfFile(to);
      if (target && !allowed.has(target)) found.push(`${from} -> ${to}`);
    }
  }
  return found.sort();
}

describe('architecture: node libraries', () => {
  it('gives every src/nodes library folder a valid manifest', () => {
    const folders = fs.readdirSync(nodesDir, { withFileTypes: true }).filter((e) => e.isDirectory()
      && fs.existsSync(path.join(nodesDir, e.name, 'index.ts'))
      && ([...STANDARD_LIBRARIES, ...OPTIONAL_LIBRARIES] as readonly string[]).includes(e.name)).map((e) => e.name);
    expect([...manifests.keys()].sort()).toEqual(folders.sort());
    for (const [folder, manifest] of manifests) {
      expect(manifest.name, `${folder} manifest name`).toBe(folder);
      expect(manifest.version, `${folder} version`).toMatch(/^\d+\.\d+\.\d+$/);
      expect(Array.isArray(manifest.dependsOn)).toBe(true);
      expect(fs.existsSync(path.join(root, manifest.changelog.file)), `${folder} changelog file`).toBe(true);
      expect(manifest.changelog.section.length).toBeGreaterThan(0);
    }
  });

  it('gives every optional library a manifest that matches its folder', () => {
    for (const [name, manifest] of optionalManifests) {
      expect(manifest.name, `${name} manifest name`).toBe(name);
      expect(manifest.version, `${name} version`).toMatch(/^\d+\.\d+\.\d+$/);
      expect(fs.existsSync(path.join(root, manifest.changelog.file)), `${name} changelog file`).toBe(true);
      expect(fs.existsSync(path.join(builtinsDir, name, 'index.ts')), `${name} index.ts`).toBe(true);
    }
  });

  it('declares only known libraries as dependencies, with no cycle and core depending on none', () => {
    const known = new Set([...STANDARD_LIBRARIES, ...OPTIONAL_LIBRARIES]);
    for (const [name, manifest] of [...manifests, ...optionalManifests]) {
      for (const dep of manifest.dependsOn) expect(known.has(dep as never), `${name} depends on unknown ${dep}`).toBe(true);
      expect(manifest.dependsOn, `${name} lists itself`).not.toContain(name);
    }
    expect(manifests.get('core')!.dependsOn, 'core depends on no other library').toEqual([]);
    const visiting = new Set<string>();
    const visit = (name: string): void => {
      expect(visiting.has(name), `dependency cycle through ${name}`).toBe(false);
      visiting.add(name);
      for (const dep of manifestOf(name)?.dependsOn ?? []) visit(dep);
      visiting.delete(name);
    };
    for (const name of [...manifests.keys(), ...optionalManifests.keys()]) visit(name);
  });

  it('keeps the standard-library list in step with the manifests', () => {
    // Optional libraries have a manifest once they ship.
    const standard = [...manifests.keys()].filter((name) => !(OPTIONAL_LIBRARIES as readonly string[]).includes(name));
    expect(standard.sort()).toEqual([...STANDARD_LIBRARIES].sort());
  });

  it('names every built-in cascade.<library>.<Node> in a known library', () => {
    const bad = builtinNodeRegistrations.map((r) => r.moduleId)
      .filter((id) => id.startsWith('cascade.') && !([...STANDARD_LIBRARIES, ...OPTIONAL_LIBRARIES] as readonly string[]).includes(libraryOfModule(id) ?? ''));
    expect(bad, 'built-in node outside a known library namespace').toEqual([]);
  });

  it('lets a library import only core and its declared dependencies', () => {
    const fresh = boundaryViolations().filter((edge) => !(edge in KNOWN_LIBRARY_VIOLATIONS));
    expect(fresh, 'library imports another library it does not declare: move the shared code to src/utils or contracts, or declare dependsOn in library.json').toEqual([]);
  });

  it('keeps node definitions out of the node menu Studio loads first', () => {
    const graph = importGraph() as Map<string, { files: string[] }>;
    const reached = new Set(['src/editor/nodeTemplates.ts']);
    for (const file of reached) for (const to of graph.get(file)?.files ?? []) reached.add(to);
    expect([...reached].filter((file) => file.startsWith('packages/runtime/src/builtins/')), 'add the menu entries in src/nodes/<library>/index.ts, as geo does').toEqual([]);
  });

  it('lists only violations that still exist and explains each', () => {
    const found = new Set(boundaryViolations());
    expect(Object.keys(KNOWN_LIBRARY_VIOLATIONS).filter((edge) => !found.has(edge)), 'fixed: delete from KNOWN_LIBRARY_VIOLATIONS').toEqual([]);
    for (const [edge, reason] of Object.entries(KNOWN_LIBRARY_VIOLATIONS)) expect(reason.length, edge).toBeGreaterThan(10);
  });
});
