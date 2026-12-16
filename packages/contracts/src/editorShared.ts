import type { JsonValue } from "./values.js";

/** Types both `editor.ts` and `editorLists.ts` use, here so neither imports the other for them. */

export type VisibleWhen = Readonly<{ param: string; equals?: JsonValue; in?: readonly JsonValue[]; not?: readonly JsonValue[] }>;

export interface EditorKeyIssue {
  readonly severity: "error" | "warning";
  readonly code: string;
  readonly message: string;
}
