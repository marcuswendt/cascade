import { writable } from 'svelte/store';

/** The list item picked in the panel or the Viewer: both read and set it. */
export interface EditorSelection { nodeId: string; prop: string; itemId: string }

export const editorSelection = writable<EditorSelection | null>(null);
