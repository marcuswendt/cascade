/**
 * The pre-push gate's narrowing of "related tests" for a leaf runtime builtin
 * (scripts/related-tests.mjs). `vitest related` reached every builtin from the
 * registry barrels, so look.ts ran 78 test files; the narrowing must still run
 * every test that imports the file or names its node types, and hand anything
 * else back to `vitest related`.
 */
import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { isBuiltinLeaf, isRuntimeCore, narrowRelated } from '../scripts/related-tests.mjs';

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

  it('leaves out of a runtime file\'s tests only the Studio ones with no loop', () => {
    const { related, tests } = narrowRelated(root, ['packages/runtime/src/runtimeGraphCook.ts']);
    expect(related).toEqual([]);
    // They start a runtime themselves, or through the CLI, the player or a test helper.
    for (const test of ['runtime-copies', 'concurrent-nodes', 'cli-project-runtime', 'player-app', 'studio-loop', 'loop-worker'])
      expect(tests).toContain(`tests/${test}.test.ts`);
    // Studio graphs whose loops run in a runtime.
    for (const test of ['studio-textures', 'foreach-round-trip', 'feedback-round-trip', 'loop-boxes'])
      expect(tests).toContain(`tests/${test}.test.ts`);
    // Studio graphs with no loop: they never start one.
    for (const test of ['graph', 'expressions', 'cook-scheduler']) expect(tests).not.toContain(`tests/${test}.test.ts`);
  });

  it('keeps a Studio test for a runtime file Studio also uses outside loops', () => {
    // Graph.ts imports expressions/bundlePaths.ts itself.
    expect(narrowRelated(root, ['packages/runtime/src/expressions/bundlePaths.ts']).tests).toContain('tests/graph.test.ts');
  });

  it('leaves everything else to vitest related', () => {
    const files = ['packages/runtime/src/builtins/index.ts', 'packages/runtime/src/builtins/core/index.ts', 'src/cli/run.ts'];
    for (const file of files) expect(isBuiltinLeaf(file) || isRuntimeCore(file)).toBe(false);
    expect(narrowRelated(root, files)).toEqual({ related: files, tests: [], notes: [] });
  });
});
