<script lang="ts">
  /**
   * One node parameter drawn with Studio's own widgets: the scrub field and
   * slider, the expression sigma, the keyed diamond, and the row gestures
   * (parameterRowActions.ts). The Inspector draws every parameter with it and
   * the Editor panel draws each published parameter with it, so the two can
   * never disagree about what a row is. Extra controls go in the slot.
   */
  import type { Node } from '@/nodes/Node';
  import type { Prop } from '@/types/node.types';
  import PortEditor from './components/PortEditor.svelte';
  import NumberInput from './components/NumberInput.svelte';
  import ExpressionInput from './components/ExpressionInput.svelte';
  import Diamond from '@lucide/svelte/icons/diamond';
  import { keyState } from './keyframeGesture';
  import { normalizeType } from '@/types/coreTypes';
  import { isNumberControl, numberAs } from '../../packages/contracts/src/index.js';
  import { isDriven, numberView, withValue, type RowInheritance } from './inheritedRows';
  import { keyParameterAt, parameterDragSourceFor, parameterGesturesFor } from './parameterRowActions';

  export let node: Node;
  export let parameter: any;
  /** The writer: Inspector and Editor both go through setStudioParameter. */
  export let onChange: (value: any) => void;
  /** Called once before an expression replaces the value, for undo. */
  export let onRecordHistory: () => void = () => {};
  export let onAction: ((action: string, nodeId: string) => void) | undefined = undefined;
  /** A key was set or removed from this row. */
  export let onKeyed: () => void = () => {};
  /** Overrides the parameter's own label (a published label). */
  export let label: string | undefined = undefined;
  /** Narrows the slider (a published range); unset fields keep the prop's. */
  export let range: { min?: number; max?: number; step?: number } | undefined = undefined;
  /** Draws a non-numeric row as a select of these (published options), whatever the prop declares. */
  export let choices: { value: unknown; label: string }[] | undefined = undefined;

  /** The published control: a number one draws a text prop (a number or a blank) as a number, and writes it back as text. */
  export let control: string | undefined = undefined;

  /** A published `inherits` row: what it shows while blank and what a revert writes. */
  export let inherited: RowInheritance | undefined = undefined;
  export let onRevert: (blank: any) => void = () => {};
  /** The Editor panel's one-line row: label, control, value. The Inspector leaves it off. */
  export let compact = false;

  let keyTick = 0;
  let scrubLabel: HTMLElement | null = null;
  const context = {
    node: () => node,
    keyed: () => { keyTick += 1; onKeyed(); },
    keying: () => { if (inheriting && numeric) changeNumber(inherited?.value); },
  };
  const gestures = parameterGesturesFor(context);
  const dragSource = parameterDragSourceFor(context);

  /** The backing prop: the same store since the two parameter systems were
   *  unified, which is what lets the row offer a key or an expression. */
  $: bound = (node?.props?.[parameter.name] as Prop | undefined) ?? null;
  $: asText = bound?.type === 'text' && isNumberControl(control);
  $: numeric = !!bound && (asText || bound.type === 'number' || bound.type === 'int');
  const changeNumber = (next: any) => onChange(asText ? numberAs('', next) : next);
  $: inheriting = !!inherited?.blank && !isDriven(bound);
  $: ranged = bound && range ? withRange(bound, range) : bound;
  $: shown = ranged && asText ? numberView(ranged, inherited?.value) : ranged && inheriting ? withValue(ranged, inherited?.value) : ranged;
  $: value = inheriting ? inherited?.value : parameter.value;
  $: title = label ?? parameter.options?.label ?? parameter.name;
  $: fieldId = `param-${node?.id}-${parameter.name}`;

  /** A live view of the prop with the published range on top, so the slider
   *  narrows while value, expression and keys stay the prop's own. */
  function withRange(prop: Prop, narrow: NonNullable<typeof range>): Prop {
    const params = () => ({
      ...prop.params,
      ...(narrow.min !== undefined ? { min: narrow.min } : {}),
      ...(narrow.max !== undefined ? { max: narrow.max } : {}),
      ...(narrow.step !== undefined ? { step: narrow.step } : {}),
    });
    return new Proxy(prop, { get: (target, key) => (key === 'params' ? params() : (target as any)[key]) });
  }

  function key() {
    context.keying();
    if (keyParameterAt(node, parameter.name)) context.keyed();
  }

  /** Typing something unparseable into the value field: Houdini's gesture. */
  function setExpression(expression: string) {
    const parm = node?.parm(parameter.name);
    if (!parm) return;
    onRecordHistory();
    parm.setExpression(expression);
    node.markDirty();
    context.keyed();
  }

  $: port = { name: title, dataType: parameter.dataType, value, connections: [], options: choices ? { ...parameter.options, choices } : parameter.options ?? {} };
</script>

<div class="parameter" class:compact class:inheriting use:gestures={parameter.name}>
  {#if parameter.options?.action}
    <div class="parameter-action-value">
      <button class="parameter-action" on:click={() => onAction?.(parameter.options.action, node.id)}>{title}</button>
      <PortEditor
        port={{ name: 'Selected', dataType: parameter.dataType, value: parameter.value, connections: [], options: {} }}
        {node}
        direction="output"
      />
    </div>
  {:else if numeric && shown}
    <!-- A numeric parameter gets the same row a prop does: a keyed marker, the
         sigma, and a value field you can type an expression into. Not the
         PortEditor path, whose number field cannot hold `$T * 0.25`. -->
    <div class="parameter-bound">
      <div class="parameter-head">
        <!-- Same `name · type` title PortEditor gives its rows. -->
        <span
          class="parameter-name"
          bind:this={scrubLabel}
          use:dragSource={parameter.name}
          title={`${title} · ${normalizeType(parameter.dataType)}`}
        >{title}</span>
        {#key `${parameter.name}-${keyTick}`}
          <button
            class="key-toggle {node ? keyState(node, parameter.name) : 'none'}"
            on:click|stopPropagation={key}
            title="Key at the current frame (alt-click the row to set, ctrl-click to delete, right-click for the channel)"
          >
            <Diamond size={9} />
          </button>
        {/key}
      </div>
      {#key `${parameter.name}-${shown.expression ?? ''}-${keyTick}`}
        <ExpressionInput prop={shown} propKey={parameter.name} {node} onValueChange={changeNumber}>
          <NumberInput
            prop={shown}
            id={fieldId}
            scrubHandle={scrubLabel}
            onValueChange={changeNumber}
            onExpressionChange={setExpression}
          />
        </ExpressionInput>
      {/key}
    </div>
  {:else if shown}
    {#key `${parameter.name}-${shown.expression ?? ''}-${keyTick}`}
      <ExpressionInput prop={shown} propKey={parameter.name} {node} onValueChange={onChange}>
        <PortEditor {port} {node} direction="input" onChange={onChange} />
      </ExpressionInput>
    {/key}
  {:else}
    <PortEditor {port} {node} direction="input" onChange={onChange} />
  {/if}
  <slot />
  {#if inheriting}
    <p class="inherit" title={`inherits ${inherited?.from}`}>inherits {inherited?.from}</p>
  {:else if inherited?.revert !== undefined}
    <p class="inherit"><button title={`Inherit ${inherited.from} again`} aria-label={`Revert ${title} to inherit ${inherited.from}`} on:click={() => onRevert(inherited?.revert)}>Revert</button></p>
  {/if}
</div>

<style>
  .parameter {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    column-gap: 6px;
    align-items: start;
  }

  .parameter.inheriting > :global(:not(.inherit)) {
    opacity: 0.55;
  }

  .inherit {
    grid-column: 1 / -1;
    margin: 2px 0 4px;
    color: var(--text-muted);
    font-size: 10px;
  }

  .inherit button {
    padding: 0;
    border: none;
    background: none;
    color: inherit;
    font: inherit;
    text-decoration: underline;
    cursor: pointer;
  }

  /* One line. A two-column label and control, the key over the label's end, the sigma in its own gutter, and the
     inherits mark in the panel's left padding, so no row shifts its slider. */
  .parameter.compact { position: relative; min-height: 26px; align-items: center; }
  .compact .parameter-bound,
  .compact :global(.port-editor) { display: flex; align-items: center; gap: 6px; min-height: 26px; padding: 0; border: none; }
  .compact .parameter-head,
  .compact :global(.port-editor > .row) { position: relative; flex: 0 0 36%; min-width: 0; margin: 0; }
  .compact .parameter-bound > :global(.expression-wrapper),
  .compact :global(.port-editor > .value) { flex: 1; min-width: 0; margin: 0; }
  .compact :global(.port-editor .dot) { display: none; }
  .compact :global(:is(input[type='text'], input[type='number'], select)) { padding-top: 2px; padding-bottom: 2px; font-size: 11px; }
  .compact :global(.slider) { min-width: 0; }
  .compact :global(.number-input) { width: 54px; }
  .compact :global(.expression-view) { min-height: 22px; padding: 1px 6px; }
  .compact .key-toggle { position: absolute; right: 0; background: var(--bg-panel); }
  .compact :global(:is(.key-toggle.none, .add-expression)) { opacity: 0; }
  .compact:is(:hover, :focus-within) :global(:is(.key-toggle.none, .add-expression)) { opacity: 1; }
  .compact .inherit { position: absolute; left: -11px; top: 0; width: 10px; height: 26px; margin: 0; overflow: hidden; font-size: 0; line-height: 26px; }
  .compact .inherit::before { content: '↳'; font-size: 10px; }
  .compact .inherit:has(button)::before { content: none; }
  .compact .inherit button { width: 10px; height: 26px; text-decoration: none; }
  .compact .inherit button::before { content: '↺'; font-size: 11px; }

  .parameter-action-value {
    min-width: 0;
  }

  .parameter-bound {
    min-width: 0;
    padding: 7px 0;
    border-bottom: 1px solid var(--border-faint);
  }

  .parameter-head {
    display: flex;
    align-items: center;
    margin-bottom: 5px;
  }

  .parameter-name {
    overflow: hidden;
    color: var(--text-primary);
    font-size: 11px;
    text-overflow: ellipsis;
    white-space: nowrap;
    /* The only affordance the drag gets; the title stays `name · type`. */
    cursor: grab;
  }

  /* The keyed marker: faint with no channel so the row is not cluttered,
     solid when a key sits on the playhead. Global because the Inspector's
     prop rows draw the same marker. */
  :global(.key-toggle) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 14px;
    height: 14px;
    margin-left: 4px;
    padding: 0;
    border: none;
    border-radius: 2px;
    background: transparent;
    color: var(--text-faintest);
    opacity: 0.35;
    cursor: pointer;
    vertical-align: middle;
    transition: opacity 0.15s ease, color 0.15s ease;
  }

  :global(.key-toggle:hover) {
    opacity: 1;
    color: var(--text-secondary);
  }

  :global(.key-toggle.keyed) {
    opacity: 1;
    color: var(--accent-primary, var(--text-secondary));
  }

  :global(.key-toggle.keyed-here) {
    opacity: 1;
    color: var(--accent-primary, var(--text-bright));
    background: color-mix(in oklab, var(--accent-primary, var(--text-bright)) 22%, transparent);
  }
</style>
