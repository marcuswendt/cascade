<script lang="ts">
  /**
   * One collapsible heading of the Editor panel: a group or a subgroup, with how many rows it holds.
   * A folder with a `toggle` gets an on/off switch beside its name; a greyed-out folder dims and
   * locks it (its rows are greyed out by the panel).
   */
  export let name: string;
  export let sub = false;
  export let count: number;
  export let open: boolean;
  export let onToggle: () => void;
  /** The folder switch: null when the folder has none. */
  export let switchOn: boolean | null = null;
  export let onSwitch: (on: boolean) => void = () => {};
  /** Greyed out: its switch is off, or its own or an enclosing `disabledWhen` holds. */
  export let disabled = false;
  /** The switch cannot be used: greyed out by something other than itself. */
  export let locked = false;
</script>

<h3 class:sub class:disabled><button aria-expanded={open} on:click={onToggle}>
  <span aria-hidden="true">{open ? '▾' : '▸'}</span> {name} <span class="count">{count}</span>
</button>{#if switchOn !== null}<input type="checkbox" role="switch" aria-label="{name} on" checked={switchOn}
  disabled={locked} on:change={(event) => onSwitch(event.currentTarget.checked)} />{/if}</h3>

<style>
  h3 { display: flex; align-items: center; gap: 6px; margin: 10px 0 2px; font-size: 10px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; color: var(--text-muted); }
  h3.sub { margin-top: 4px; text-transform: none; }
  h3.disabled button { opacity: 0.5; }
  button { flex: 1; min-width: 0; padding: 2px 0; background: none; border: none; font: inherit; letter-spacing: inherit; text-transform: inherit; text-align: left; color: inherit; cursor: pointer; }
  .count { font-weight: 400; }
  input { margin: 0; accent-color: var(--editor-accent, var(--accent)); cursor: pointer; }
</style>
