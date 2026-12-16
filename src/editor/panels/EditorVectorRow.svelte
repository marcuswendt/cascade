<script lang="ts">
  /**
   * Number parameters that share a `row` name (Scale X, Y and Z) on one line: Studio's own
   * VectorInput, one scrub field per parameter, each writing its own (node, prop).
   */
  import type { Prop } from '@/types/node.types';
  import type { PublishedParameter } from '../../../packages/contracts/src/index.js';
  import VectorInput from '../components/VectorInput.svelte';
  import { publishedRange, type PublishedRow } from '../publishedRows';

  export let name: string;
  export let rows: readonly PublishedRow<any, any>[];
  export let disabled = false;
  export let write: (published: PublishedParameter, value: unknown) => void;

  $: ranges = rows.map(row => publishedRange(row.published, row.parameter.options ?? {}));
  $: current = rows.map(row => Number(row.parameter.value));
  $: step = ranges[0]?.step ?? (rows.every(row => row.published.control === 'int') ? 1 : undefined);
  $: prop = { value: current, params: { min: ranges.map(range => range.min), max: ranges.map(range => range.max), ...(step !== undefined ? { step } : {}) }, disabled } as unknown as Prop;
  $: titles = rows.map(row => row.published.label ?? row.published.id).join(', ');

  function change(next: number[]) {
    next.forEach((value, index) => {
      if (!Object.is(value, current[index])) write(rows[index]!.published, value);
    });
    current = next;
  }
</script>

<div class="line" class:disabled inert={disabled} aria-disabled={disabled || undefined} title={titles}>
  <span class="name">{name}</span>
  <div class="fields"><VectorInput {prop} id={`line-${rows[0]?.published.id}`} onValueChange={change} /></div>
</div>
{#each rows.filter(row => row.published.help) as row (row.published.id)}<p class="help">{row.published.help}</p>{/each}

<style>
  .line { display: flex; align-items: center; gap: 6px; min-height: 26px; }
  .line.disabled { opacity: 0.4; }
  .name { flex: 0 0 36%; min-width: 0; overflow: hidden; color: var(--text-primary); font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
  .fields { flex: 1; min-width: 0; }
  .help { margin: 2px 0 6px; font-size: 10px; color: var(--text-disabled); }
</style>
