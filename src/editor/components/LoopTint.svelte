<script lang="ts">
  /** A quiet area behind the nodes of each open loop (see ../loopAreas). The canvas draws it in graph coordinates. */
  import type { Graph } from '@/nodes/Graph';
  import { loopAreas, outline } from '../loopAreas';

  let { graph, positions, sizeOf, revision }: {
    graph: Graph;
    positions: ReadonlyMap<string, { x: number; y: number }>;
    sizeOf: (id: string) => { width: number; height: number } | null;
    revision: number;
  } = $props();

  // The canvas hands over new positions on every wire, move and cook. Each step
  // here stops when its own answer is the same, so a cook redraws nothing.
  const blocks = $derived((void positions, graph.loopBlocks));
  const areas = $derived(loopAreas(blocks));
  const paths = $derived((void revision, areas.map(({ nodes }) => outline(nodes.flatMap(({ id }) => {
    const at = positions.get(id);
    return at ? [{ x: at.x, y: at.y, ...(sizeOf(id) ?? { width: 82, height: 38 }) }] : [];
  })))));
</script>

{#if areas.length}
  <svg aria-hidden="true">
    {#each areas as { end, level }, i (end)}
      <path data-loop={end.id} d={paths[i]} stroke-width={16 + 28 * level} />
    {/each}
  </svg>
{/if}

<style>
  svg {
    position: absolute;
    overflow: visible;
    pointer-events: none;
  }

  /* The stroke is the margin and rounds the corners. Opacity on the whole path, so nested areas add up. */
  path {
    fill: var(--text-subtle);
    stroke: var(--text-subtle);
    stroke-linejoin: round;
    opacity: 0.12;
  }
</style>
