/**
 * The pre-push gate's narrowing of "related tests" for a leaf runtime builtin
 * (scripts/related-tests.mjs). `vitest related` reached every builtin from the
 * registry barrels, so look.ts ran 78 test files; the narrowing must still run
 * every test that imports the file or names its node types, and hand anything
 * else back to `vitest related`.
 */
import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { isBuiltinLeaf, narrowRelated } from '../scripts/related-tests.mjs';

const root = path.resolve(import.meta.dirname, '..');

describe('narrowRelated', () => {
  it('picks the tests that import a leaf builtin or name its node type, not every runtime test', () => {
    const { related, tests } = narrowRelated(root, ['packages/runtime/src/builtins/core/look.ts']);
    expect(related).toEqual([]);
    expect(tests).toContain('tests/look-node.test.ts'); // names cascade.core.Look
    expect(tests).toContain('tests/core-node-registration.test.ts'); // imports the core barrel
    expect(tests).not.toContain('tests/editor-export.test.ts');
    expect(tests.length).toBeLessThan(20);
  });

  it('finds node types a barrel registers by name, from the executor file it imports lazily', () => {
    // image/index.ts: lazy("Mask", maskDefinition, () => import("./library.js"))
    const { related, tests } = narrowRelated(root, ['packages/runtime/src/builtins/image/libraryOut.ts']);
    expect(related).toEqual([]);
    expect(tests.length).toBeGreaterThan(0);
  });

  it('leaves everything that is not a leaf builtin to vitest related', () => {
    const files = ['packages/runtime/src/runtimeGraphCook.ts', 'packages/runtime/src/builtins/index.ts', 'packages/runtime/src/builtins/core/index.ts', 'src/cli/run.ts'];
    for (const file of files) expect(isBuiltinLeaf(file)).toBe(false);
    expect(narrowRelated(root, files)).toEqual({ related: files, tests: [], notes: [] });
  });
});
