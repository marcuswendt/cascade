<script lang="ts">
  /**
   * Which piece or step of the loops around the viewed node to look at: a
   * number per loop, outermost first, counted from 1. Changes only what is
   * shown (`definition/loopView.ts`). The last one means "follow the last".
   * A strip over the bottom edge of the picture, which keeps its size, and below the viewer's own bars.
   */
  import { onMount } from 'svelte';
  import type { Graph } from '@/nodes/Graph';
  import type { Node } from '@/nodes/Node';
  import { loopAbove } from '@/nodes/loopBoxes';
  import { loopChoices, loopViews } from '@/nodes/loopShown';
  import { chooseLoopPass } from '@/nodes/definition/loopView';
  import ScrubField from '../components/ScrubField.svelte';
  import { scrub, type ScrubOptions } from '../components/scrub';

  export let graph: Graph;
  export let node: Node;

  interface Row { loop: Node; word: 'Piece' | 'Step'; at: number; count: number }
  let rows: Row[] = [];
  let waits = false;
  let seen = '';

  function read(target: Node = node): void {
    const loops: Node[] = [];
    for (let loop = loopAbove<Node>(target); loop; loop = loopAbove<Node>(loop)) loops.unshift(loop);
    const view = loops.length ? loopViews.get(loops[0]) : undefined;
    const next = loops.flatMap((loop): Row[] => {
      const pass = view?.passes.get(loop);
      if (!pass?.count) return []; // not run yet, or no pass of it in the one shown around it
      const at = Math.min(loopChoices.get(loop) ?? Infinity, pass.count - 1) + 1;
      return [{ loop, word: pass.kind === 'piece' ? 'Piece' : 'Step', at, count: pass.count }];
    });
    // The scheduler speaks often; an unchanged row must not be drawn again over a half-typed number.
    const key = JSON.stringify([view?.waits, next.map(({ loop, word, at, count }) => [loop.id, word, at, count])]);
    if (key === seen && next.every(({ loop }, index) => loop === rows[index].loop)) return;
    seen = key;
    rows = next;
    waits = !!view?.waits;
  }
  $: read(node);

  // ViewerPanel makes another of these for another graph.
  onMount(() => graph.scheduler.subscribe(() => read()));

  /** An open loop goes by its Loop's name, not its Loop End's. */
  function nameOf(loop: Node): string {
    const from = loop.inputs.find(port => port.name === 'loop')?.connections[0]?.from.nodeId;
    return (from && graph.getNode(from)?.id) || loop.id;
  }

  const rowOf = (loop: Node) => rows.find(row => row.loop === loop);

  function choose(loop: Node, at: number): void {
    const row = rowOf(loop);
    if (!row || !Number.isFinite(at)) return;
    const index = Math.min(Math.max(Math.round(at), 1), row.count) - 1;
    void chooseLoopPass(loop, graph as never, index === row.count - 1 ? null : index);
    read();
  }

  function type(loop: Node, input: HTMLInputElement): void {
    if (input.value.trim()) choose(loop, Number(input.value));
    input.value = String(rowOf(loop)?.at ?? '');
    // Enter leaves it focused, and a focused field takes no drag.
    input.blur();
  }

  const options = (loop: Node): ScrubOptions => ({
    field: true,
    getValue: () => rowOf(loop)?.at ?? 1,
    setValue: at => choose(loop, at),
    // Four pixels a pass, or the whole loop in about 300 when it is long.
    meta: () => { const count = rowOf(loop)?.count ?? 1; return { min: 1, max: count, integer: true, step: Math.max(1, count / 75) }; },
    disabled: () => (rowOf(loop)?.count ?? 1) < 2,
  });
</script>

{#if rows.length}
  <div class="loop-passes" role="group" aria-label="What to look at in the loop">
    {#each rows as { loop, word, at, count } (loop)}
      <div class="pass">
        {#if rows.length > 1}<span class="loop" title={nameOf(loop)}>{nameOf(loop)}</span>{/if}
        <span>{word}</span>
        <ScrubField atMin={at === 1} atMax={at === count} disabled={count < 2} onStep={(direction, event) => choose(loop, at + direction * (event.shiftKey ? 10 : 1))}>
          <input
            type="number" min="1" max={count} step="1" value={at} disabled={count < 2}
            style:width="{String(count).length + 5}ch"
            aria-label={`${word} of ${nameOf(loop)} to look at, 1 to ${count}`}
            title="Drag, type or step. The last one follows the last."
            use:scrub={options(loop)}
            on:change={event => type(loop, event.currentTarget)}
          />
        </ScrubField>
        <span>of {count}</span>
      </div>
    {/each}
    <span class="waits" role="status">{waits ? 'Shows the next time the loop runs' : ''}</span>
  </div>
{/if}

<style>
  .loop-passes {
    flex: none; display: flex; flex-wrap: wrap; gap: 4px 14px; align-items: center; padding: 4px 8px;
    font-size: 11px; color: var(--text-tertiary); background: var(--surface-panel); border-top: 1px solid var(--border-subtle);
  }
  .pass { display: flex; gap: 5px; align-items: center; min-width: 0; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .loop { overflow: hidden; max-width: 14ch; text-overflow: ellipsis; color: var(--text-secondary); }
  input {
    font: inherit; text-align: center; color: var(--text-primary); appearance: textfield;
    padding-block: 2px; border: 1px solid var(--border-subtle); border-radius: 3px;
  }
  input:focus { outline: none; border-color: var(--accent); }
  input::-webkit-inner-spin-button { display: none; }
</style>
