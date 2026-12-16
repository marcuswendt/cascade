import { writable } from 'svelte/store';

export interface EditorSelection {
  nodeId: string;
  prop: string;
  itemId: string;
}

export const editorSelection = writable<EditorSelection | null>(null);
