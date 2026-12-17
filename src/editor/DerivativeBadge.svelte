<script context="module" lang="ts">
  // Loaded only when the app was opened with `?derivative=<id>`, so the
  // lookup and the badge stay out of the Studio entry bundle.
  export type Derivative = { id: string; studioMode: string; parent: string; parentGraph?: string; graph: string };

  /** The brand derivative `id` names, from /api/derivatives, or null. */
  export async function lookupDerivative(id: string): Promise<Derivative | null> {
    const found = await fetch('/api/derivatives').then((r) => r.ok ? r.json() : null).catch(() => null);
    return found?.derivatives?.find((item: { id: string }) => item.id === id) ?? null;
  }
</script>

<script lang="ts">
  export let derivative: Derivative;
</script>

<div class="derivative-mode" role="status">
  <span>{derivative.studioMode}</span>
  {#if derivative.parentGraph}<a href={`?graph=${encodeURIComponent(derivative.parentGraph)}`}>from {derivative.parent}</a>{:else}<span>from {derivative.parent}</span>{/if}
</div>

<style>
  /* Same slot as the stale-build notice: a condition the whole document is
     subject to belongs above the document, not in a toast. */
  .derivative-mode {
    position: fixed; right: 12px; bottom: 12px; z-index: 50; display: flex; gap: 8px;
    padding: 4px 10px; border-radius: 6px; font-size: 12px;
    background: var(--panel-bg, #1e1e1e); color: var(--text, #ddd); opacity: 0.9;
  }
  .derivative-mode a { color: inherit; }
</style>
