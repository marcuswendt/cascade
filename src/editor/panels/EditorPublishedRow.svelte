<script lang="ts">
  /**
   * One published parameter in the Editor panel: the Inspector's own row, its help, or why it is
   * missing. A greyed-out row (`disabledWhen`, or a folder switched off) stays in view and inert.
   */
  import type { PublishedParameter } from '../../../packages/contracts/src/index.js';
  import ParameterRow from '../ParameterRow.svelte';
  import { publishedChoices, publishedRange, type PublishedRow } from '../publishedRows';
  import type { RowInheritance } from '../inheritedRows';

  export let row: PublishedRow<any, any>;
  export let version: number;
  /** The published node did not load (it has no parameters), rather than being absent. */
  export let unloaded = false;
  export let inherited: RowInheritance | undefined = undefined;
  export let disabled = false;
  export let write: (published: PublishedParameter, value: unknown) => void;
  export let revert: (published: PublishedParameter, blank: unknown) => void;
  export let recordOnce: () => void;
  export let onKeyed: () => void;
</script>

{#if row.node && row.parameter}
  <div class="published" class:disabled inert={disabled} aria-disabled={disabled || undefined}>
    {#key `${version}:${row.published.id}`}
      <ParameterRow compact
        node={row.node}
        parameter={row.parameter}
        label={row.published.label}
        control={row.published.control}
        range={publishedRange(row.published, row.parameter.options ?? {})}
        choices={publishedChoices(row.published)}
        onChange={(value) => write(row.published, value)}
        onRecordHistory={recordOnce}
        {onKeyed}
        {inherited}
        onRevert={(blank) => revert(row.published, blank)}
      />
    {/key}
    {#if row.published.help}<p class="help">{row.published.help}</p>{/if}
  </div>
{:else}
  <p class="missing">{row.published.label ?? row.published.id}: {row.published.node}.{row.published.prop} {unloaded
    ? 'is unavailable: its node did not load (the Log in Studio says why)'
    : 'is not in this graph'}</p>
{/if}

<style>
  .published.disabled { opacity: 0.4; }
  .help,
  .missing { margin: 2px 0 6px; font-size: 10px; color: var(--text-disabled); }
</style>
