/**
 * The gestures on a parameter row, shared by the Inspector and the Editor
 * panel so a published parameter behaves exactly like the same row in the
 * Inspector: alt-click keys, ctrl-click deletes the key, right-click opens the
 * channel, and the name drags out as its `NODE/parm` address.
 *
 * `node` is read through a getter, never captured: renaming a node with the
 * row open would otherwise key, or hand out a path for, a node that is gone.
 */
import type { Node } from '@/nodes/Node';
import { deleteKeyAtPlayhead, setKeyAtPlayhead, toggleKeyAtPlayhead } from './keyframeGesture';
import { requestTimelineFocus } from './stores/timelineFocus';
import { dockviewStore } from './dockview/dockview-store.svelte';

export interface ParameterRowContext {
  readonly node: () => Node | null | undefined;
  /** A key was set or removed; the caller re-renders its marker. */
  readonly keyed: () => void;
  /** Called before a key is set: a row showing an inherited value writes it, so the key holds what is shown. */
  readonly keying?: () => void;
}

/** Key `key` at the playhead. Returns whether anything changed. */
export function keyParameterAt(node: Node | null | undefined, key: string, mode: 'set' | 'toggle' = 'toggle'): boolean {
  if (!node) return false;
  const result = mode === 'set' ? setKeyAtPlayhead(node, key) : toggleKeyAtPlayhead(node, key);
  if (result === 'unavailable') return false;
  node.markDirty();
  return true;
}

/** Ctrl-click. Deleting nothing is not an error, and not a re-render either. */
function deleteKeyframeAt(node: Node | null | undefined, key: string): boolean {
  if (!node || deleteKeyAtPlayhead(node, key) !== 'removed') return false;
  node.markDirty();
  return true;
}

/** Right-click a parameter: open the Timeline on that parameter's channel. */
function openChannelEditor(node: Node | null | undefined, key: string): void {
  if (!node) return;
  requestTimelineFocus(node.id, key);
  dockviewStore.focusOrOpenPanel('timeline-main', 'timeline', 'Timeline', 'graph-main', 'below');
}

/**
 * The row's mouse gestures as a Svelte action.
 *
 * The macOS collision: ctrl-click raises `contextmenu` as well as (sometimes)
 * `click`, and `contextmenu` opens the channel editor. So the branch is on the
 * modifier: ctrl means delete in either handler, and `stamp` keeps one
 * physical gesture to one action — whichever event arrives first owns it.
 */
export function parameterGesturesFor(context: ParameterRowContext) {
  return (element: HTMLElement, key: string) => {
    let stamp = -1;
    const ctrlDelete = (event: MouseEvent) => {
      if (event.timeStamp - stamp < 500) return;
      stamp = event.timeStamp;
      if (deleteKeyframeAt(context.node(), key)) context.keyed();
    };
    const onClick = (event: MouseEvent) => {
      if (event.ctrlKey) {
        event.preventDefault();
        ctrlDelete(event);
        return;
      }
      if (!event.altKey) return;
      event.preventDefault();
      // Set, never toggle: while scrubbing you cannot see whether a key sits on
      // this frame, so a toggle would sometimes delete for an invisible reason.
      context.keying?.();
      if (keyParameterAt(context.node(), key, 'set')) context.keyed();
    };
    const onContextMenu = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.ctrlKey) {
        ctrlDelete(event);
        return;
      }
      openChannelEditor(context.node(), key);
    };
    element.addEventListener('click', onClick);
    element.addEventListener('contextmenu', onContextMenu);
    return {
      destroy() {
        element.removeEventListener('click', onClick);
        element.removeEventListener('contextmenu', onContextMenu);
      },
    };
  };
}

/**
 * The parameter's name as a drag source carrying `NODE/parm`, the string
 * `ch()` takes. Only the name, never the row: a draggable row would swallow
 * the press-and-move that drags a slider. On a numeric row the name also
 * scrubs (scrub.ts) on a plain left-drag; Option/Alt-drag carries the path.
 */
export function parameterDragSourceFor(context: ParameterRowContext) {
  return (element: HTMLElement, key: string) => {
    const onDragStart = (event: DragEvent) => {
      const node = context.node();
      if (!event.dataTransfer || !node) return;
      // Stop the graph canvas reading this as the start of a node move.
      event.stopPropagation();
      event.dataTransfer.setData('text/plain', `${node.id}/${key}`);
      event.dataTransfer.effectAllowed = 'copy';
    };
    // The attribute rather than the property: jsdom does not implement the
    // `draggable` setter.
    element.setAttribute('draggable', 'true');
    element.addEventListener('dragstart', onDragStart);
    return {
      destroy() {
        element.removeEventListener('dragstart', onDragStart);
      },
    };
  };
}
