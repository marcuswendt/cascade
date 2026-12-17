/// <reference path="./worker-modules.d.ts" />
/**
 * Monaco's language workers: the TypeScript worker for TypeScript and
 * JavaScript, the plain editor worker for anything else (the build carries no
 * CSS, HTML or JSON workers).
 */
import EditorWorker from 'monaco-esm/editor/editor.worker.js?worker';
import TypeScriptWorker from 'monaco-esm/language/typescript/ts.worker.js?worker';

export function workerFor(label: string): Worker {
  return label === 'typescript' || label === 'javascript' ? new TypeScriptWorker() : new EditorWorker();
}

(globalThis as typeof globalThis & { MonacoEnvironment?: { getWorker(moduleId: string, label: string): Worker } }).MonacoEnvironment = {
  getWorker: (_moduleId, label) => workerFor(label),
};
