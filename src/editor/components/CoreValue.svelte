<script lang="ts">
  import { coerceImageRef, isIntegerType, normalizeType, TYPE_COMPONENTS } from '@/types/coreTypes';
  import { onDestroy } from 'svelte';
  import { isStudioSurface } from '@/nodes/definition/studioImages';
  import StructuredValue from './StructuredValue.svelte';
  import { typeRenderer } from './typeRenderers';
  import './registerRenderers';
  import { scrub, type ScrubMeta, type ScrubOptions } from './scrub';
  import { evaluateArithmetic, nudgeValue } from './fieldMaths';
  import { NUMBER_PATTERN } from './numberFieldCommit';
  import { choiceGroups } from '../editorGroups';
  import ScrubField from './ScrubField.svelte';
  import {
    colorCss,
    colorHex,
    inferCascadeType,
    mediaUrl,
    normalizeColorTuple,
    summarizeValue,
    type PresentationMode,
  } from './typePresentation';

  export let type = 'any';
  export let value: any;
  export let mode: PresentationMode = 'inspect';
  export let readOnly = false;
  export let port: any = null;
  export let node: any = null;
  export let onChange: ((value: any) => void) | null = null;
  /** The cook this value came from. A file-backed image is rewritten at the
   *  same path on every cook, so the path alone cannot bust the browser's
   *  cache — the version can. */
  export let version = 0;

  const GEOMETRY_TYPES = new Set(['geometry', 'points', 'lines', 'polyline', 'rects']);

  $: normalizedType = normalizeType(type);
  $: effectiveType = normalizedType === 'any' ? inferCascadeType(value) : normalizedType;
  $: components = TYPE_COMPONENTS[effectiveType] ?? 0;
  $: isMatrix = effectiveType.startsWith('mat');
  $: matrixSide = isMatrix ? Math.sqrt(components) : 0;
  $: wantsInteger = isIntegerType(effectiveType);
  $: labels = effectiveType === 'color' ? ['R', 'G', 'B', 'A'] : ['X', 'Y', 'Z', 'W'].slice(0, components);
  // Object and array renderers are viewers. Keep the validated JSON editor for
  // writable parameters; named custom renderers may still provide onChange.
  $: renderer = !readOnly && (effectiveType === 'object' || effectiveType === 'array')
    ? null
    : typeRenderer(effectiveType);

  /**
   * A parameter is "bounded" when its declaration gives both a min and a max.
   * Only then is a slider honest — a slider over an unknown range invents a
   * scale, and dragging it would imply limits the node never stated.
   */
  $: bounds = {
    min: Number(port?.options?.min),
    max: Number(port?.options?.max),
    step: port?.options?.step ?? (effectiveType === 'int' ? 1 : 'any'),
  };
  $: bounded = Number.isFinite(bounds.min) && Number.isFinite(bounds.max) && bounds.max > bounds.min;
  $: choices = Array.isArray(port?.options?.choices) ? port.options.choices : [];

  function clampNumber(next: number): number {
    if (!Number.isFinite(next)) return bounds.min;
    const clamped = Math.min(bounds.max, Math.max(bounds.min, next));
    return effectiveType === 'int' ? Math.round(clamped) : clamped;
  }
  $: image = effectiveType === 'image' ? coerceImageRef(value) : null;
  let imageSrc = '';
  let settling: ReturnType<typeof setTimeout> | undefined;
  $: showImage(image?.path, version);
  /** A picture still on the GPU costs a readback to show here, so it waits until the cooks pause. */
  function showImage(path: string | undefined, version: number) {
    clearTimeout(settling);
    const show = () => { imageSrc = path ? mediaUrl(path, { width: mode === 'view' ? 1800 : 320, version }) : ''; };
    if (path && isStudioSurface(path)) settling = setTimeout(show, 200);
    else show();
  }
  onDestroy(() => clearTimeout(settling));
  $: color = normalizeColorTuple(value);

  function commit(next: any) {
    if (!readOnly && onChange) onChange(next);
  }

  /**
   * A vector's components take the declared range, one range across all of
   * them. Typing 4 into a component bounded at −1..1 is the same mistake as
   * typing it into a bounded float, and until the contract admitted a range on
   * a vector there was nothing here to enforce.
   */
  function setComponent(index: number, raw: string | number) {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return;
    const next = Array.isArray(value) ? [...value] : new Array(components).fill(0);
    const ranged = bounded ? clampNumber(parsed) : parsed;
    next[index] = wantsInteger ? Math.round(ranged) : ranged;
    commit(next);
    // Held locally as well: the parent writes the parameter in place, which
    // this component cannot observe, and the next component edit (or the next
    // frame of a scrub) builds on this array.
    if (!readOnly && onChange) value = next;
  }

  /** The declared range and step, as the scrubber reads them. */
  function scrubMeta(): ScrubMeta {
    return {
      min: Number.isFinite(bounds.min) ? bounds.min : undefined,
      max: Number.isFinite(bounds.max) ? bounds.max : undefined,
      step: typeof port?.options?.step === 'number' ? port.options.step : undefined,
      integer: wantsInteger,
    };
  }

  /** Scrub one component of a vector or matrix. A vector component is a
   *  scrub number (`field`): drag anywhere on it, click to type. */
  function componentScrub(index: number, handle = false, field = false): ScrubOptions {
    return {
      handle,
      field: field && editable,
      getValue: () => (Array.isArray(value) ? Number(value[index] ?? 0) : 0),
      setValue: (next) => setComponent(index, next),
      meta: scrubMeta,
      disabled: () => readOnly || !onChange,
    };
  }

  function colorScrub(index: number, handle = false): ScrubOptions {
    return {
      handle,
      getValue: () => color[index] ?? 0,
      setValue: (next) => setColor(index, String(next)),
      meta: () => ({ min: 0, max: 1, step: 0.01 }),
      disabled: () => readOnly || !onChange,
    };
  }

  function scalarScrub(): ScrubOptions {
    return {
      getValue: () => Number(value ?? 0) || 0,
      setValue: (next) => {
        const settled = bounded ? clampNumber(next) : (effectiveType === 'int' ? Math.round(next) : next);
        commit(settled);
        if (!readOnly && onChange) value = settled;
      },
      meta: scrubMeta,
      disabled: () => readOnly || !onChange,
    };
  }

  $: editable = !readOnly && Boolean(onChange);
  const component = (index: number) => (Array.isArray(value) ? Number(value[index] ?? 0) : 0);

  /** Enter or blur on a vector component: a number, or a sum such as `10+5`
   *  worked out. Anything else puts the value back; an expression is made
   *  with the Σ beside the row, as before. */
  function commitComponent(input: HTMLInputElement, index: number) {
    const text = input.value.trim();
    const typed = NUMBER_PATTERN.test(text) ? Number(text) : evaluateArithmetic(text);
    if (typed !== null) setComponent(index, typed);
    input.value = String(component(index));
  }

  /** Arrow keys and the ‹ › buttons: one step, ten with Shift. */
  function stepComponent(index: number, direction: number, coarse: boolean) {
    const meta = scrubMeta();
    const step = typeof meta.step === 'number' ? meta.step : wantsInteger ? 1 : 0.01;
    setComponent(index, nudgeValue(component(index), direction, step, meta, coarse));
  }

  function componentKeydown(event: KeyboardEvent, index: number) {
    const input = event.currentTarget as HTMLInputElement;
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      stepComponent(index, event.key === 'ArrowUp' ? 1 : -1, event.shiftKey);
      input.value = String(component(index));
    } else if (event.key === 'Enter') {
      input.blur();
    } else if (event.key === 'Escape') {
      input.value = String(component(index));
      input.blur();
    }
  }

  /** Where a bounded component sits in its range, for the thin fill under it.
   *  Set as the one property (`style:--fill`), never the whole style, which
   *  would wipe the scrub ruler's `--scrub-x` on every value a drag writes. */
  function fill(component: unknown): string | null {
    if (!bounded) return null;
    const fraction = (Number(component) - bounds.min) / (bounds.max - bounds.min);
    const clamped = Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0;
    return `${(clamped * 100).toFixed(2)}%`;
  }

  function identity() {
    const next = new Array(components).fill(0);
    for (let index = 0; index < matrixSide; index++) next[index * matrixSide + index] = 1;
    commit(next);
  }

  function setColor(index: number, raw: string) {
    const next = [...color] as [number, number, number, number];
    next[index] = Math.max(0, Math.min(1, Number(raw)));
    commit(next);
    if (!readOnly && onChange) value = next;
  }

  function setColorHex(hex: string) {
    const next = normalizeColorTuple(hex);
    next[3] = color[3];
    commit(next);
  }

  function selectChoice(raw: string) {
    const choice = choices.find((candidate: any) => String(candidate.value) === raw);
    if (choice) commit(choice.value);
  }

</script>

<div class="core-value mode-{mode}" data-type={effectiveType}>
  {#if renderer}
    {#if renderer.kind === 'project'}
      <svelte:component
        this={renderer.component}
        {value}
        {readOnly}
        {mode}
        onChange={readOnly ? null : commit}
        panelName={renderer.panelName}
        rendererType={renderer.rendererType}
      />
    {:else}
      <svelte:component
        this={renderer.component}
        {value}
        {port}
        {readOnly}
        {mode}
        {node}
        onChange={readOnly ? null : commit}
      />
    {/if}
  {:else if isMatrix}
    <div class="matrix" style="grid-template-columns: repeat({matrixSide}, minmax(0, 1fr))">
      {#each Array(components) as _, index}
        <input
          aria-label="Row {Math.floor(index / matrixSide) + 1}, column {(index % matrixSide) + 1}"
          type="number"
          class="cell"
          disabled={readOnly}
          value={Array.isArray(value) ? value[index] ?? 0 : 0}
          use:scrub={componentScrub(index)}
          on:change={(event) => setComponent(index, event.currentTarget.value)}
        />
      {/each}
    </div>
    {#if !readOnly}<button class="reset" on:click={identity}>Identity</button>{/if}
  {:else if effectiveType === 'color'}
    <div class="color-row">
      {#if readOnly}
        <span class="swatch" style="background:{colorCss(color)}"></span>
      {:else}
        <input aria-label="Color" type="color" value={colorHex(color)} on:input={(event) => setColorHex(event.currentTarget.value)} />
      {/if}
      <span class="color-css">{colorCss(color)}</span>
    </div>
    {#if !readOnly || mode === 'view'}
      <div class="vector">
        {#each color as component, index}
          <label class="component">
            <span use:scrub={colorScrub(index, true)}>{labels[index]}</span>
            <input aria-label={labels[index]} type="number" min="0" max="1" step="0.01" disabled={readOnly} value={component} use:scrub={colorScrub(index)} on:change={(event) => setColor(index, event.currentTarget.value)} />
          </label>
        {/each}
      </div>
    {/if}
  {:else if components > 0}
    <div class="vector">
      {#each Array(components) as _, index}
        {@const current = Array.isArray(value) ? Number(value[index] ?? 0) : 0}
        <!-- A div, not a label: a label would hand its clicks to the first
             ‹ › button inside it. -->
        <div class="component">
          <span use:scrub={componentScrub(index, true)}>{labels[index]}</span>
          <ScrubField
            grow
            atMin={bounded && current <= bounds.min}
            atMax={bounded && current >= bounds.max}
            disabled={!editable}
            onStep={(direction, event) => stepComponent(index, direction, event.shiftKey)}
          >
            <input
              aria-label={labels[index]}
              class:ranged={bounded}
              style:--fill={fill(current)}
              type="text"
              inputmode="decimal"
              spellcheck="false"
              autocomplete="off"
              min={Number.isFinite(bounds.min) ? bounds.min : undefined}
              max={Number.isFinite(bounds.max) ? bounds.max : undefined}
              step={port?.options?.step ?? (wantsInteger ? 1 : 'any')}
              disabled={readOnly}
              value={current}
              use:scrub={componentScrub(index, false, true)}
              on:keydown={(event) => componentKeydown(event, index)}
              on:change={(event) => commitComponent(event.currentTarget, index)}
            />
          </ScrubField>
        </div>
      {/each}
    </div>
  {:else if choices.length > 0}
    <select
      aria-label={port?.name ?? 'choice'}
      class="single"
      disabled={readOnly}
      value={String(value ?? '')}
      on:change={(event) => selectChoice(event.currentTarget.value)}
    >
      {#each choiceGroups(choices as any[]) as item}
        {#if item.group}
          <optgroup label={item.group}>
            {#each item.choices as choice}<option value={String(choice.value)}>{choice.label}</option>{/each}
          </optgroup>
        {:else}
          <option value={String(item.choices[0].value)}>{item.choices[0].label}</option>
        {/if}
      {/each}
    </select>
  {:else if effectiveType === 'bool'}
    <label class="boolean"><input type="checkbox" disabled={readOnly} checked={Boolean(value)} on:change={(event) => commit(event.currentTarget.checked)} /> {Boolean(value) ? 'true' : 'false'}</label>
  {:else if (effectiveType === 'float' || effectiveType === 'int') && bounded}
    <!-- A bounded number gets a slider, because most parameters here have a
         range that means something — a gamma, a percentage, a contribution —
         and a range you can feel is worth far more than a range you have to
         remember. The number stays editable beside it for the cases where you
         know the value you want. -->
    <div class="slider-row">
      <input
        aria-label={effectiveType}
        type="range"
        min={bounds.min}
        max={bounds.max}
        step={bounds.step}
        disabled={readOnly}
        value={value ?? bounds.min}
        on:input={(event) => commit(clampNumber(Number(event.currentTarget.value)))}
      />
      <input
        aria-label="{effectiveType} value"
        type="number"
        class="slider-number"
        min={bounds.min}
        max={bounds.max}
        step={bounds.step}
        disabled={readOnly}
        value={value ?? bounds.min}
        use:scrub={scalarScrub()}
        on:change={(event) => commit(clampNumber(Number(event.currentTarget.value)))}
      />
    </div>

  {:else if effectiveType === 'float' || effectiveType === 'int'}
    <input aria-label={effectiveType} type="number" class="single" step={effectiveType === 'int' ? 1 : 'any'} disabled={readOnly} value={value ?? 0} use:scrub={scalarScrub()} on:change={(event) => commit(effectiveType === 'int' ? Math.round(Number(event.currentTarget.value)) : Number(event.currentTarget.value))} />
  {:else if effectiveType === 'string'}
    {#if mode === 'view' && readOnly}<pre class="text-value">{value ?? ''}</pre>{:else}<input aria-label="string" type="text" class="single" disabled={readOnly} value={value ?? ''} on:change={(event) => commit(event.currentTarget.value)} />{/if}
  {:else if effectiveType === 'image'}
    <div class="image">
      {#if image}
        <img src={imageSrc || undefined} alt={image.path} loading="lazy" />
        <div class="meta">{summarizeValue(image, effectiveType)}</div>
        <div class="path" title={image.path}>{image.path}</div>
      {:else}
        <div class="summary">No image reference</div>
      {/if}
      {#if !readOnly}
        <div class="structured">
          {#if typeof value === 'string'}
            <input aria-label="image path" type="text" class="single" value={value} on:change={(event) => commit(event.currentTarget.value)} />
          {:else}
            <StructuredValue {value} type="image" {onChange} />
          {/if}
        </div>
      {/if}
    </div>
  {:else if effectiveType === 'texture'}
    <div class="texture">
      <div class="meta">{summarizeValue(value, effectiveType)}</div>    </div>
  {:else if GEOMETRY_TYPES.has(effectiveType)}
    <!-- Loaded on the first geometry shown, to keep it out of first paint. -->
    {#await import("./GeometryPreview.svelte") then { default: GeometryPreview }}
      <GeometryPreview {value} type={effectiveType} />
    {/await}
    {#if !readOnly}<div class="structured"><StructuredValue {value} type={effectiveType} {onChange} /></div>{/if}
  {:else if effectiveType === 'asset' && typeof value === 'string'}
    <input aria-label="asset path" type="text" class="single" disabled={readOnly} value={value} on:change={(event) => commit(event.currentTarget.value)} />
  {:else if effectiveType === 'array' || effectiveType === 'object' || effectiveType === 'any' || effectiveType === 'asset'}
    <StructuredValue {value} type={effectiveType} {readOnly} {onChange} />
  {:else}
    <div class="summary">{summarizeValue(value, effectiveType)}</div>
  {/if}
</div>

<style>
  .slider-row {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .slider-row input[type='range'] {
    flex: 1;
    min-width: 0;
    accent-color: var(--accent);
    height: 14px;
  }

  .slider-row .slider-number {
    width: 52px;
    flex: 0 0 52px;
  }

  .core-value { min-width: 0; }
  .core-value.mode-view { width: min(100%, 1100px); margin: auto; padding: 24px; box-sizing: border-box; }
  .vector { display: flex; gap: 5px; }
  .component { display: flex; align-items: center; gap: 3px; flex: 1; min-width: 0; }
  .component span { width: 9px; flex: none; color: var(--text-faint); font-size: 9px; user-select: none; }
  /* A bounded component shows where it sits in its range: a hairline along
     the bottom edge, not a second control. An editable one is a scrub field,
     whose theme.css background draws the same hairline from --fill. */
  .vector input.ranged:disabled { background: linear-gradient(var(--accent) 0 0) 0 100% / var(--fill, 0) 2px no-repeat var(--surface-raised); }
  .matrix { display: grid; gap: 4px; }
  input[type='number'], input[type='text'], select { width: 100%; min-width: 0; box-sizing: border-box; border: 1px solid var(--border-raised); border-radius: 3px; background: var(--surface-panel-alt); --scrub-bg: var(--surface-panel-alt); color: var(--text-primary); padding: 3px 5px; font: 10px ui-monospace, SFMono-Regular, Menlo, monospace; }
  input:disabled { background: var(--surface-raised); color: var(--text-dim); }
  input:focus { outline: none; border-color: var(--accent-alt-deep); }
  .reset { margin-top: 4px; border: 1px solid var(--border-raised); border-radius: 3px; background: none; color: var(--text-dim); font-size: 9px; cursor: pointer; }
  .boolean { color: var(--text-tertiary); font: 10px ui-monospace, SFMono-Regular, Menlo, monospace; }
  .image img { display: block; width: 100%; max-height: 70vh; object-fit: contain; border-radius: 4px; background: var(--surface-void); }
  .meta, .path, .summary, .notice, .color-css { overflow: hidden; color: var(--text-subtle); font: 9px ui-monospace, SFMono-Regular, Menlo, monospace; text-overflow: ellipsis; white-space: nowrap; }
  .meta { margin-top: 5px; }
  .path { color: var(--text-faintest); }
  .notice { margin-top: 3px; color: var(--syntax-muted); }
  .color-row { display: flex; align-items: center; gap: 7px; margin-bottom: 5px; }
  input[type='color'] { width: 28px; height: 22px; border: 0; padding: 0; background: none; }
  .swatch { width: 24px; height: 18px; border: 1px solid var(--border-strong); border-radius: 3px; }
  .structured { margin-top: 7px; }
  .text-value { margin: 0; color: var(--text-primary); white-space: pre-wrap; overflow-wrap: anywhere; font: 12px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace; }
  .mode-view .vector, .mode-view .matrix { max-width: 720px; margin-inline: auto; }
  .mode-view .component span, .mode-view input, .mode-view .boolean { font-size: 12px; }
</style>
