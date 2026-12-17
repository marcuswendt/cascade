/**
 * @field/cascade-code-editor: the Monaco TypeScript editor behind Cascade
 * Studio's code panel, published apart from @field/cascade so the core stays
 * small (Monaco and its TypeScript worker are most of what it used to ship).
 *
 * Studio never imports this package. Its server finds it at serve time (in
 * the project, or beside a global install) and serves dist/ under
 * /vendor/code-editor/; the code panel loads index.js from there and checks
 * `apiVersion`. Without it the panel is a plain monospace editor with a hint
 * to install this.
 */
import { monaco } from './monaco';

/** Bumped when CodeEditorOptions or CodeEditorHandle change shape; Studio falls back to its plain editor on a mismatch. */
export const apiVersion = 1;

export interface CodeEditorOptions {
  value: string;
  readOnly: boolean;
  fontSize: number;
  theme: 'vs' | 'vs-dark';
  /** A declaration file for completion (`declare namespace Cascade { ... }`). */
  extraLib?: { content: string; filePath: string };
  onChange(): void;
  /** Shift+Enter. */
  onCompile(): void;
  /** Escape. */
  onEscape(): void;
  /** Cmd/Ctrl+K. */
  onPackageSearch(): void;
}

export interface CodeEditorHandle {
  getValue(): string;
  setValue(value: string): void;
  /** Replaces the selection (or inserts at the caret) and leaves the caret after the text. */
  insertText(text: string): void;
  focus(): void;
  setFontSize(px: number): void;
  setTheme(theme: 'vs' | 'vs-dark'): void;
  dispose(): void;
}

/** Monaco's CSS is a file beside this module; linked once, on the first editor. */
let styled = false;
function linkStyles(): void {
  if (styled || typeof document === 'undefined') return;
  styled = true;
  const sheet = 'code-editor.css';
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL(sheet, import.meta.url).href;
  document.head.appendChild(link);
}

export function createCodeEditor(container: HTMLElement, options: CodeEditorOptions): CodeEditorHandle {
  linkStyles();
  monaco.typescript.typescriptDefaults.setCompilerOptions({
    target: monaco.typescript.ScriptTarget.ES2020,
    allowNonTsExtensions: true,
    moduleResolution: monaco.typescript.ModuleResolutionKind.NodeJs,
    module: monaco.typescript.ModuleKind.ESNext,
    noEmit: true,
    esModuleInterop: true,
    jsx: monaco.typescript.JsxEmit.None,
    allowJs: true,
  });
  if (options.extraLib) monaco.typescript.typescriptDefaults.setExtraLibs([options.extraLib]);

  const editor = monaco.editor.create(container, {
    value: options.value,
    language: 'typescript',
    theme: options.theme,
    minimap: { enabled: false },
    fontSize: options.fontSize,
    automaticLayout: true,
    readOnly: options.readOnly,
  });
  editor.addCommand(monaco.KeyMod.Shift | monaco.KeyCode.Enter, () => options.onCompile());
  editor.addCommand(monaco.KeyCode.Escape, () => options.onEscape());
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK, () => options.onPackageSearch());
  editor.onDidChangeModelContent(() => options.onChange());

  return {
    getValue: () => editor.getValue(),
    setValue: (value) => editor.setValue(value),
    insertText(text) {
      const selection = editor.getSelection();
      if (!selection) return;
      editor.executeEdits('insert-text', [{ range: selection, text }]);
      editor.setPosition({ lineNumber: selection.startLineNumber, column: selection.startColumn + text.length });
      editor.focus();
    },
    focus: () => editor.focus(),
    setFontSize: (fontSize) => editor.updateOptions({ fontSize }),
    // Monaco's theme is global, so this also covers any other editor on the page.
    setTheme: (theme) => monaco.editor.setTheme(theme),
    dispose: () => editor.dispose(),
  };
}
