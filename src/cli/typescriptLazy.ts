/**
 * TypeScript, loaded when a project node's source has to be parsed.
 *
 * `import ts from 'typescript'` costs about 100 ms and every CLI and MCP call
 * paid it, though only graphs with project nodes (or aliases that `replace`)
 * read a definition out of source. Built-in nodes never do.
 */
type TypeScript = typeof import('typescript');

let loaded: TypeScript | undefined;

export async function loadTypescript(): Promise<TypeScript> {
  loaded ??= (await import('typescript')).default;
  return loaded;
}
