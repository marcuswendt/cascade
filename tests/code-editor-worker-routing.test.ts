import { describe, expect, it, vi } from 'vitest';

// Moved from tests/monaco-worker-routing.test.ts when Monaco left the core for
// @field/cascade-code-editor (packages/code-editor).
vi.mock('monaco-esm/editor/editor.worker.js?worker', () => ({
  default: class EditorWorker { readonly kind = 'editor'; },
}));
vi.mock('monaco-esm/language/typescript/ts.worker.js?worker', () => ({
  default: class TypeScriptWorker { readonly kind = 'typescript'; },
}));

describe('code editor worker routing', () => {
  it('uses the TypeScript worker only for TypeScript-family languages', async () => {
    await import('../packages/code-editor/src/workers');
    const environment = (globalThis as typeof globalThis & {
      MonacoEnvironment: { getWorker(moduleId: string, label: string): { kind: string } };
    }).MonacoEnvironment;

    expect(environment.getWorker('', 'typescript').kind).toBe('typescript');
    expect(environment.getWorker('', 'javascript').kind).toBe('typescript');
    expect(environment.getWorker('', 'json').kind).toBe('editor');
  });
});
