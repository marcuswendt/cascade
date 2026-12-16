<script lang="ts">
  /**
   * "Build panel": the strip above one published row. The handle drags it (to a row, a heading, a tab,
   * another row's X/Y/Z slot); the menu does the same from the keyboard, and sets its conditions.
   * Every change is one call of `apply`, which the panel records as one undo step.
   */
  import type { EditorDeclaration, PublishedParameter } from '../../../packages/contracts/src/index.js';
  import {
    joinRow, leaveRow, placeParameter, ruleFrom, RULE_TESTS, setParameterTab, setRule, simpleRule, splitKey, stepParameter,
    type BuildDrag, type BuildTarget, type RuleTest,
  } from '../panelBuilder';

  export let parameter: PublishedParameter;
  /** Every published parameter, for rule and row choices. */
  export let all: readonly PublishedParameter[];
  export let headings: readonly string[];
  export let tabs: readonly string[];
  /** Number rows may share an X/Y/Z line, so they offer a slot to drop on. */
  export let joinable = false;
  /** Hidden by its `visibleWhen` right now: drawn so it can still be arranged. */
  export let hidden = false;
  export let apply: (edit: (editor: EditorDeclaration) => EditorDeclaration) => void;
  export let start: (drag: BuildDrag, event: DragEvent) => void;
  export let end: () => void;
  export let over: (target: BuildTarget, event: DragEvent) => void;
  export let drop: (target: BuildTarget, event: DragEvent) => void;

  $: id = parameter.id;
  $: label = parameter.label ?? parameter.id;
  $: key = parameter.group ? (parameter.subgroup ? `${parameter.group}/${parameter.subgroup}` : parameter.group) : '';
  $: others = all.filter(item => item.id !== id);
  $: mates = others.filter(item => (item.group ?? '') === (parameter.group ?? '') && (item.subgroup || '') === (parameter.subgroup || ''));
  $: mate = parameter.row ? mates.find(item => item.row === parameter.row)?.id ?? '' : '';
  let open = false;
  let newGroup = '';

  /** The rule forms, filled from the declared rule when it is one plain condition. */
  type Form = { param: string; test: RuleTest; value: string };
  const RULES = [['visibleWhen', 'Shown when'], ['disabledWhen', 'Greyed out when']] as const;
  let forms: Record<string, Form> = {};
  $: if (open) forms = Object.fromEntries(RULES.map(([name]) => [name, simpleRule(parameter[name]) ?? { param: others[0]?.id ?? '', test: 'equals', value: '' }]));

  function onKey(event: KeyboardEvent) {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    apply(editor => stepParameter(editor, id, event.key === 'ArrowUp' ? -1 : 1));
  }
  const moveTo = (value: string) => apply(editor => placeParameter(editor, id, value ? splitKey(value) : { group: '' }));
</script>

<div class="bar" class:hidden>
  <button class="handle" draggable="true" aria-label="Move {label}" title="Drag to another row, a heading or a tab; or press ↑ ↓"
    on:dragstart={(event) => start({ kind: 'param', id }, event)} on:dragend={end} on:keydown={onKey}>⠿</button>
  <span class="name">{label}{#if parameter.row}<em> · {parameter.row}</em>{/if}{#if hidden}<em> · hidden now</em>{/if}</span>
  {#if joinable}
    <span class="slot" role="group" aria-label="Same row as {label}" title="Drop a number here to put it on this X/Y/Z row"
      on:dragover={(event) => over({ kind: 'join', id }, event)} on:drop={(event) => drop({ kind: 'join', id }, event)}>X/Y/Z</span>
  {/if}
  <button class="more" aria-expanded={open} aria-label="Arrange {label}" on:click={() => { open = !open; }}>⋯</button>
</div>
{#if open}
  <div class="menu" role="group" aria-label="Arrange {label}">
    <div class="line">
      <button on:click={() => apply(editor => stepParameter(editor, id, -1))}>Move up</button>
      <button on:click={() => apply(editor => stepParameter(editor, id, 1))}>Move down</button>
    </div>
    <label class="line">Group
      <select aria-label="Group of {label}" value={key} on:change={(event) => moveTo(event.currentTarget.value)}>
        <option value="">No group</option>
        {#each headings as heading (heading)}<option value={heading}>{heading.replace('/', ' › ')}</option>{/each}
      </select>
    </label>
    <form class="line" on:submit|preventDefault={() => { if (newGroup.trim()) moveTo(newGroup.trim()); newGroup = ''; }}>
      <input aria-label="New group for {label}" placeholder="New group, or Group/Sub" bind:value={newGroup} /><button type="submit">Move</button>
    </form>
    <label class="line">Tab
      <select aria-label="Tab of {label}" value={parameter.tab ?? ''} on:change={(event) => apply(editor => setParameterTab(editor, id, event.currentTarget.value || undefined))}>
        <option value="">Its folder's</option>
        {#each tabs as tab (tab)}<option value={tab}>{tab}</option>{/each}
      </select>
    </label>
    {#if joinable}
      <label class="line">Same row as
        <select aria-label="Same row as" value={mate} on:change={(event) => { const value = event.currentTarget.value; apply(editor => (value ? joinRow(editor, id, value) : leaveRow(editor, id))); }}>
          <option value="">Its own row</option>
          {#each mates as item (item.id)}<option value={item.id}>{item.label ?? item.id}</option>{/each}
        </select>
      </label>
    {/if}
    {#each RULES as [name, title] (name)}
      {@const form = forms[name]}
      {#if parameter[name] !== undefined && !simpleRule(parameter[name])}
        <div class="line">{title}: a combined rule (edit it in the JSON)
          <button on:click={() => apply(editor => setRule(editor, id, name, undefined))}>Clear</button></div>
      {:else if form}
        <form class="line" aria-label="{title} for {label}" on:submit|preventDefault={() => apply(editor => setRule(editor, id, name, ruleFrom(form.param, form.test, form.value)))}>
          {title}
          <select aria-label="{title}: parameter" bind:value={form.param}>
            {#each others as item (item.id)}<option value={item.id}>{item.label ?? item.id}</option>{/each}
          </select>
          <select aria-label="{title}: test" bind:value={form.test}>
            {#each RULE_TESTS as test (test)}<option value={test}>{test}</option>{/each}
          </select>
          <input aria-label="{title}: value" placeholder="false, 2, tilt" bind:value={form.value} />
          <button type="submit" disabled={!form.param}>Set</button>
          {#if parameter[name] !== undefined}<button type="button" on:click={() => apply(editor => setRule(editor, id, name, undefined))}>Clear</button>{/if}
        </form>
      {/if}
    {/each}
  </div>
{/if}

<style>
  .bar { display: flex; align-items: center; gap: 6px; margin-top: 4px; font-size: 10px; color: var(--text-muted); }
  .bar.hidden { opacity: 0.6; }
  .handle { padding: 0 4px; background: none; border: 1px solid var(--border-subtle); border-radius: 3px; color: var(--text-tertiary); cursor: grab; }
  .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .slot { padding: 0 6px; border: 1px dashed var(--border-subtle); border-radius: 3px; }
  .more { background: none; border: none; color: var(--text-tertiary); cursor: pointer; }
  .menu { display: grid; gap: 4px; margin: 2px 0 6px; padding: 6px; border: 1px solid var(--border-faint); border-radius: 3px; font-size: 10px; }
  .line { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
  .menu input, .menu select, .menu button { font-size: 10px; }
</style>
