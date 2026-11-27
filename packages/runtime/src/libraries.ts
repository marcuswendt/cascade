/**
 * Which node libraries exist and which a project has switched on.
 *
 * A library is a `cascade.<library>.*` namespace. The standard ones are always
 * on, so a graph or a commons that uses only those needs no declaration. The
 * optional ones (`audio`, `anim`, `video`) load only when the project names
 * them in `cascade.json`:
 *
 *   { "libraries": ["video"] }
 *
 * This file is plain data and string checks on purpose: `cascade check` and the
 * project manifest import it, and it must stay free of node code. The
 * per-library manifests live beside each library's source
 * (`src/nodes/<library>/library.json`); `tests/architecture-libraries.test.ts`
 * keeps them and this list in step.
 */

/** Always on. `scene` is runtime-only (it has no Studio class folder). */
export const STANDARD_LIBRARIES = ['core', 'geo', 'math', 'pop', 'scene', 'image', 'assert'] as const;

/** Load only when declared in `cascade.json` `libraries`. */
export const OPTIONAL_LIBRARIES = ['audio', 'anim', 'video', 'gen'] as const;

const MODULE_LIBRARY = /^cascade\.([a-z][a-z0-9]*)\.[A-Za-z]/;

/** `cascade.video.Encode` -> `video`; a project or commons id -> null. */
export function libraryOfModule(moduleId: string): string | null {
  return MODULE_LIBRARY.exec(moduleId)?.[1] ?? null;
}

const isOptional = (name: string) => (OPTIONAL_LIBRARIES as readonly string[]).includes(name);
const isStandard = (name: string) => (STANDARD_LIBRARIES as readonly string[]).includes(name);

/**
 * The `libraries` value of `cascade.json`, checked. Absent means none beyond the
 * standard ones. Standard names are accepted (and are a no-op) so a project can
 * list everything it relies on.
 */
export function parseDeclaredLibraries(input: unknown): string[] {
  if (input === undefined) return [];
  const known = `Optional: ${OPTIONAL_LIBRARIES.join(', ')}. Always on: ${STANDARD_LIBRARIES.join(', ')}.`;
  if (!Array.isArray(input)) throw new Error(`cascade.json libraries must be an array of library names such as ["video"]. ${known}`);
  for (const name of input) {
    if (typeof name !== 'string' || !(isOptional(name) || isStandard(name))) {
      throw new Error(`cascade.json libraries: ${JSON.stringify(name)} is not a node library. ${known}`);
    }
  }
  return [...new Set(input as string[])];
}

/**
 * One line per optional library a graph uses without declaring it, or an empty
 * list. `nodes` are `{ id, module }` pairs; ids only decorate the message.
 */
export function undeclaredLibraryErrors(
  nodes: ReadonlyArray<{ readonly id?: string; readonly module: string }>,
  declared: readonly string[],
): string[] {
  const missing = new Map<string, string[]>();
  for (const node of nodes) {
    const library = libraryOfModule(node.module);
    if (!library || !isOptional(library) || declared.includes(library)) continue;
    const uses = missing.get(library) ?? [];
    uses.push(node.id ? `${node.module} (node ${node.id})` : node.module);
    missing.set(library, uses);
  }
  return [...missing].map(([library, uses]) =>
    `library/undeclared: ${uses.join(', ')} ${uses.length === 1 ? 'is' : 'are'} in the optional "${library}" library, which this project has not declared. Add "libraries": ["${library}"] to cascade.json.`);
}
