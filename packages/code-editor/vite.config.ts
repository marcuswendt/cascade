import { defineConfig } from 'vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The exports map hides package.json; the entry resolves to esm/vs/index.js.
const monacoEsm = path.dirname(fileURLToPath(import.meta.resolve('monaco-editor')));

/**
 * dist/index.js (one ES module), its workers and code-editor.css (with the
 * codicon font), every address relative to index.js, so the folder works
 * wherever a server mounts it (Studio: /vendor/code-editor/).
 */
export default defineConfig({
  root: import.meta.dirname,
  base: './',
  resolve: { alias: { 'monaco-esm': monacoEsm } },
  worker: { format: 'es' },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'esnext',
    sourcemap: false,
    chunkSizeWarningLimit: 8000,
    lib: {
      entry: path.join(import.meta.dirname, 'src', 'index.ts'),
      formats: ['es'],
      fileName: () => 'index.js',
      cssFileName: 'code-editor',
    },
  },
});
