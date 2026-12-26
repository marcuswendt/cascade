/**
 * Chooses which pass of a loop to look at, and runs the loop once more for it.
 *
 * That run publishes nothing: no output, state or version changes, so nothing
 * downstream cooks. It waits for the graph to be quiet, one at a time, and an
 * edit stops it. The latest choice wins.
 */
import { builtinNodeRegistration } from '../../../packages/runtime/src/builtins/index.js';
import { loopMembers, loopOwner } from '../loopBoxes.js';
import { loopChoices, loopViews } from '../loopShown.js';
import type { Node } from '../Node.js';
import type { CookScheduler } from '../CookScheduler.js';
import type { GraphHost } from '../graphHost.js';
import { attachedTo, texturesOf } from './DefinitionNode.js';
import { cookLoopBox } from './loopRunner.js';

/**
 * Whether running a node again only to look costs nothing and leaves nothing
 * behind. Only a built-in says enough about itself: a project's node can call
 * a server stage without declaring it. `assets` may read; the run refuses writes.
 */
export function safeToRerun(node: Node): boolean {
  const attached = attachedTo(node);
  if (!attached) return ['Subnet', 'Input', 'Output', 'Switch'].includes(node.type);
  const { moduleId, definition } = attached.registration;
  return builtinNodeRegistration(moduleId)?.definition === definition
    && definition.runsOn !== 'server' && definition.source !== 'live' && !definition.ioBound && !definition.keys?.length
    && (definition.capabilities ?? []).every(name => name === 'gpu' || name === 'assets');
}

const running = new WeakMap<Node, Promise<void>>();

/** Shows pass `index` of `loop`, from 0; null follows the last. Settles once it shows, or has to wait for a cook. */
export function chooseLoopPass(loop: Node, graph: GraphHost<Node>, index: number | null): Promise<void> {
  if (index === null) loopChoices.delete(loop);
  else loopChoices.set(loop, Math.max(0, Math.trunc(index)));
  const owner = loopOwner<Node>(loop) ?? loop;
  let run = running.get(owner);
  if (!run) {
    run = show(owner, graph).finally(() => { running.delete(owner); });
    running.set(owner, run);
  }
  return run;
}

async function show(owner: Node, graph: GraphHost<Node>): Promise<void> {
  const scheduler = graph.scheduler as CookScheduler;
  for (;;) {
    await scheduler.whenIdle();
    const view = loopViews.get(owner);
    if (graph.getNode(owner.id) !== owner || !view) return;
    const members = loopMembers<Node>(owner);
    const chosen = [owner, ...members].filter(node => loopChoices.has(node));
    if (chosen.length === view.applied.size && chosen.every(node => view.applied.get(node) === loopChoices.get(node))) {
      view.waits = false;
      return scheduler.viewChanged();
    }
    if (!chosen.length) {
      Object.assign(view, { passes: view.last, values: null, applied: new Map(), waits: false });
      return scheduler.viewChanged();
    }
    const wait = (): void => { view.waits = true; scheduler.viewChanged(); };
    if (owner.cookState !== 'clean' || !members.every(safeToRerun)) return wait();
    const abort = new AbortController();
    const unsubscribe = scheduler.subscribe(({ phase }) => { if (phase !== 'idle') abort.abort(new Error('superseded')); });
    try {
      const cooked = await cookLoopBox(owner, graph, attachedTo, abort.signal, texturesOf, true);
      if (!abort.signal.aborted) cooked.published(view.last);
      cooked.dispose();
      graph.textures?.collect();
    } catch {
      // Stopped by an edit: look again once that has cooked. Anything else waits for a cook, which says what failed.
      if (!abort.signal.aborted) return wait();
    } finally {
      unsubscribe();
    }
  }
}
