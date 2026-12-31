<script lang="ts">
  /**
   * What the viewed node, and the nodes behind it, said of their results with
   * `context.warn`. Over the top of the picture, below the viewer's bars.
   */
  import { onMount } from 'svelte';
  import type { Graph } from '@/nodes/Graph';
  import type { Node } from '@/nodes/Node';
  import { noticesOf, speakersBehind } from '@/nodes/nodeNotices';
  import { graphStructure } from '../stores/graphStructure';

  export let graph: Graph;
  export let node: Node;

  const MOST = 3;
  let lines: { from: string; message: string }[] = [];
  let seen = '[]';

  function read(target: Node = node): void {
    // Undo rebuilds nodes, so the live one is found by id.
    const viewed = graph.getNode(target.id) ?? target;
    const speakers = new Map<string, Node[]>();
    for (const speaker of speakersBehind<Node>(viewed, graph)) {
      for (const message of noticesOf(speaker)) speakers.set(message, [...speakers.get(message) ?? [], speaker]);
    }
    const next = [...speakers].map(([message, [first, ...others]]) => {
      const name = first === viewed ? 'This node' : first.id;
      const from = others.length ? `${name} and ${others.length} more: ` : first === viewed ? '' : `${name}: `;
      return { from, message };
    });
    // Playback reads this at every frame; the same lines are not drawn, or read aloud, again.
    const key = JSON.stringify(next);
    if (key === seen) return;
    seen = key;
    lines = next;
  }
  // The structure too: a rename or a removed wire need not cook anything.
  $: { void $graphStructure; read(node); }

  // ViewerPanel makes another of these for another graph.
  onMount(() => {
    // The scheduler speaks for every node that cooks; one look per drawn frame is enough.
    let frame = 0;
    const stop = graph.scheduler.subscribe(() => { frame ||= requestAnimationFrame(() => { frame = 0; read(); }); });
    return () => { stop(); cancelAnimationFrame(frame); };
  });
</script>

<!-- Always there, so that a screen reader hears the first notice. -->
<div class="notices-place" role="status">
  {#if lines.length}
    <div class="notices">
      {#each lines.slice(0, MOST) as { from, message } (message)}
        <p>{#if from}<span class="from">{from}</span>{/if}{message}</p>
      {/each}
      {#if lines.length > MOST}<p class="from">+{lines.length - MOST} more</p>{/if}
    </div>
  {/if}
</div>

<style>
  /* Between the bars along the top and those along the bottom. */
  .notices-place {
    position: absolute; top: 44px; bottom: 72px; left: 8px; right: 8px; z-index: 14;
    display: flex; justify-content: center; align-items: flex-start; overflow: hidden; pointer-events: none;
  }
  .notices {
    max-width: min(420px, 100%); box-sizing: border-box; padding: 5px 9px; border-radius: 4px;
    font-size: 11px; line-height: 1.4; overflow-wrap: anywhere;
    color: var(--text-secondary); background: var(--surface-panel); border: 1px solid var(--border-subtle);
  }
  p { margin: 0; }
  p + p { margin-top: 4px; }
  .from { color: var(--text-tertiary); }
</style>
