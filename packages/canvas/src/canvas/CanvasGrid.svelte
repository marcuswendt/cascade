<!-- Background dot grid. -->
<svg class="grid">
  <defs>
    <pattern id="dots" width="20" height="20" patternUnits="userSpaceOnUse">
      <circle class="grid-dot" cx="10" cy="10" r="0.5" />
    </pattern>
  </defs>
  <rect class="grid-ground" width="100%" height="100%" />
  <rect width="100%" height="100%" fill="url(#dots)" />
</svg>

<style>
  .grid {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
  }

  /* Fill as CSS, not as a presentation attribute. `fill="var(--x)"` in markup
     does not resolve, which is why these four colours survived the token pass
     and the graph stayed black in light mode while every panel around it
     turned. Anything painted with an SVG attribute is invisible to a sweep
     that reads style blocks. */
  .grid-ground {
    fill: var(--surface-void);
  }

  .grid-dot {
    fill: var(--border-faint);
  }
</style>
