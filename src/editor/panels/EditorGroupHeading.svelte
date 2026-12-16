<script lang="ts">
  /** One collapsible heading of the Editor panel: a group or a subgroup, with how many rows it holds. */
  export let name: string;
  export let sub = false;
  export let count: number;
  export let open: boolean;
  export let onToggle: () => void;
</script>

<h3 class:sub><button aria-expanded={open} on:click={onToggle}>
  <span aria-hidden="true">{open ? '▾' : '▸'}</span> {name} <span class="count">{count}</span>
</button></h3>

<style>
  h3 { margin: 10px 0 2px; font-size: 10px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; color: var(--text-muted); }
  h3.sub { margin-top: 4px; text-transform: none; }
  button { width: 100%; padding: 2px 0; background: none; border: none; font: inherit; letter-spacing: inherit; text-transform: inherit; text-align: left; color: inherit; cursor: pointer; }
  .count { font-weight: 400; }
</style>
