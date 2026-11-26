<!--
  The modal chrome shared by Studio's small dialogs: a dimmed overlay that
  closes on a click outside, a raised box and a titled header with a close
  button. The body is the default slot; the parent styles it (slot content
  keeps the parent's scoped CSS). Escape and the rest of the keyboard stay
  with the parent, which knows what its form does.
-->
<script lang="ts">
  import { createEventDispatcher } from 'svelte';
  import X from '@lucide/svelte/icons/x';

  export let title: string;
  /** Id of the heading, for aria-labelledby. */
  export let titleId: string;
  export let width = 460;
  export let maxHeight = '80vh';
  /** Fade the overlay in and slide the box down on open. */
  export let animated = false;

  const dispatch = createEventDispatcher();
  const close = () => dispatch('close');
</script>

<!-- svelte-ignore a11y-click-events-have-key-events -->
<!-- svelte-ignore a11y-no-static-element-interactions -->
<div class="dialog-overlay" class:animated on:click|self={close}>
  <div class="dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} style="width: {width}px; max-height: {maxHeight}">
    <div class="dialog-header">
      <h2 id={titleId}>{title}</h2>
      <button class="close-button" on:click={close} aria-label="Close">
        <X size={18} />
      </button>
    </div>
    <slot />
  </div>
</div>

<style>
  .dialog-overlay {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    background: var(--shade-strong);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 1000;
  }

  .dialog-overlay.animated {
    animation: fadeIn 0.15s ease;
  }

  .dialog-overlay.animated .dialog {
    animation: slideIn 0.2s ease;
  }

  @keyframes fadeIn {
    from { opacity: 0; }
    to { opacity: 1; }
  }

  @keyframes slideIn {
    from {
      opacity: 0;
      transform: translateY(-20px) scale(0.95);
    }
    to {
      opacity: 1;
      transform: translateY(0) scale(1);
    }
  }

  .dialog {
    background: var(--surface-raised);
    border-radius: 8px;
    border: 1px solid var(--border-divider);
    box-shadow: 0 16px 48px var(--shadow);
    max-width: 90vw;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .dialog-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 14px 16px;
    border-bottom: 1px solid var(--border-divider);
  }

  h2 {
    margin: 0;
    font-size: 14px;
    font-weight: 600;
    color: var(--text-primary);
  }

  .close-button {
    background: none;
    border: none;
    color: var(--text-dim);
    cursor: pointer;
    padding: 2px;
    display: flex;
  }

  .close-button:hover {
    color: var(--text-primary);
  }
</style>
