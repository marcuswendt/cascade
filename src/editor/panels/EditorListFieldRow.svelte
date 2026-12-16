<script lang="ts">
  /** One field of a list item, drawn with the Inspector's widgets: NumberInput
   *  (scrub, slider, steps, typed sums) for numbers, PortEditor for the rest.
   *  Not ParameterRow: its keys and expressions need a live graph prop. */
  import type { EditorListField } from '../../../packages/contracts/src/index.js';
  import NumberInput from '../components/NumberInput.svelte';
  import PortEditor from '../components/PortEditor.svelte';
  import { fieldPort, fieldProp, fromWidget, isNumeric } from '../lists/listWidgets';

  export let field: EditorListField;
  export let value: unknown;
  export let error = '';
  /** Absent when the value is already the default, or has none to go back to. */
  export let onReset: (() => void) | undefined = undefined;
  /** For a field that `inherits`: the label it inherits from, and whether `value` is the inherited one. */
  export let inherited: { from: string; blank: boolean } | undefined = undefined;
  export let onChange: (value: unknown) => void;

  let handle: HTMLElement | null = null;
  $: label = field.label ?? field.key;
</script>

<div class="field" class:inheriting={inherited?.blank}>
  {#if isNumeric(field)}
    <span class="label" bind:this={handle}>{label}</span>
    <NumberInput prop={fieldProp(field, value)} id="list-field-{field.key}" scrubHandle={handle} onValueChange={onChange} />
  {:else}
    <PortEditor port={fieldPort(field, value)} onChange={(next) => onChange(fromWidget(field, next))} />
  {/if}
  {#if inherited?.blank}<p class="from">inherits {inherited.from}</p>
  {:else if onReset}<button class="reset" aria-label={inherited ? `Revert ${label} to inherit ${inherited.from}` : `Reset ${label}`}
    title={inherited ? `Inherit ${inherited.from} again` : 'Reset to default'} on:click={onReset}>{inherited ? 'Revert' : 'Reset'}</button>{/if}
  {#if error}<p role="alert">{error}</p>{/if}
</div>

<style>
  .field { position: relative; padding: 5px 0; border-bottom: 1px solid var(--border-faint); }
  .label { display: inline-block; margin-bottom: 5px; font-size: 11px; color: var(--text-primary); cursor: ew-resize; }
  .reset { display: flex; align-items: flex-start; position: absolute; top: 5px; right: 0; padding: 0 4px; font-size: 9px; color: var(--text-tertiary); background: none; border: none; cursor: pointer; }
  p { margin: 2px 0; font-size: 10px; color: var(--text-primary); }
  .from { color: var(--text-muted); }
  .inheriting > :global(:not(.from)) { opacity: 0.55; }
</style>
