/** Here so `editor.ts` and `editorLists.ts` do not import each other for it. */
export interface EditorKeyIssue {
  readonly severity: "error" | "warning";
  readonly code: string;
  readonly message: string;
}
