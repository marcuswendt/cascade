<script lang="ts">
  /** Why a wire was refused, for a few seconds beside where it was dropped. */
  export let text: string;
  /** Inside the canvas, whose size keeps the note in view. */
  export let at: { x: number; y: number; width: number; height: number };

  const WIDTH = 280;
  $: left = Math.max(8, Math.min(at.x + 14, at.width - WIDTH - 8));
  // Above the pointer in the lower half, so a long reason is not cut off.
  $: vertical = at.y > at.height / 2 ? `bottom: ${at.height - at.y + 14}px` : `top: ${at.y + 14}px`;
</script>

<div class="refusal" role="status" style="left: {left}px; {vertical}; max-width: {WIDTH}px">{text}</div>

<style>
  .refusal {
    position: absolute;
    z-index: 100;
    box-sizing: border-box;
    padding: 6px 10px;
    border: 1px solid var(--border-divider);
    border-left: 3px solid var(--status-error-strong);
    border-radius: 6px;
    background: var(--surface-popover);
    color: var(--text-bright);
    font-size: 12px;
    line-height: 1.4;
    overflow-wrap: anywhere;
    pointer-events: none;
  }
</style>
