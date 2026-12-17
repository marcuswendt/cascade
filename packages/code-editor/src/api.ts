/**
 * The shape Studio and this package agree on. No Monaco here: Studio's
 * src/editor/codeEditorHost.ts imports these types (type-only) from source.
 * Bump `apiVersion` in index.ts (and Studio's CODE_EDITOR_API_VERSION) when
 * they change.
 */
export type CodeEditorTheme = 'vs' | 'vs-dark';

export interface CodeEditorOptions {
  value: string;
  readOnly: boolean;
  fontSize: number;
  theme: CodeEditorTheme;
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
  setTheme(theme: CodeEditorTheme): void;
  dispose(): void;
}
