<script lang="ts">
  import { createEventDispatcher, getContext, onMount } from 'svelte';
  import type { Node } from './types';
  import { getCanvasHost, type RunsOn } from './host';
  import type { NodeEmphasis } from './graphFocus';
  import { PORT_GEOMETRY_CONTEXT, trackPorts, type PortGeometry } from './portGeometry';

  // Everything app-side (stores, badges, colours, preview and icon
  // renderers) comes from the host; see ./host.
  const host = getCanvasHost();
  const { propUpdateCounters, graphStructure, nodeMotion, ensureNodePreviewSetting, nodePreviews } = host.stores;
  const { runsOnByModule, iconByModule, shapeByModule, moduleName, getNodeIcon, getNodeShape } = host.nodeBadge;
  const { bundleFacts, declaredBundleFields, geometryFacts } = host.portFacts;
  /** Read when the pointer arrives, so it is the value shown now. */
  const shown = (port: any): unknown => host.portFacts.shownValue ? host.portFacts.shownValue(node, port) : port.value;
  const { getPortColor } = host.theme;
  const Icon = host.renderers.icon;
  const CoreValue = host.renderers.preview;

  export let node: Node;
  export let selected = false;
  /** Set by Canvas from the selection or hover; see ./graphFocus. */
  export let emphasis: NodeEmphasis = 'none';
  export let canvasTransform: { x: number; y: number; zoom: number } = { x: 0, y: 0, zoom: 1 };
  export let cookRevision = 0;

  const dispatch = createEventDispatcher();
  // Canvas computes wire ends from this node's measured port offsets; see
  // ./portGeometry. A resize re-measures by itself; this key covers a port
  // set that changes without the node changing size.
  const portGeometry = getContext<PortGeometry | undefined>(PORT_GEOMETRY_CONTEXT) ?? null;

  onMount(() => {
    void ensureNodePreviewSetting();
  });

  // Where this node's work happens. Server-side nodes hand their work to the
  // Python bridge; browser-side nodes do it in the page; portable nodes have
  // equivalent host-selected implementations.
  $: runsOn = ((): RunsOn | null => {
    const name = moduleName((node as any).modulePath);
    return name ? ($runsOnByModule[name] ?? null) : null;
  })();

  // Watch prop update counter to force reactivity when props change
  let propsUpdateCounter = 0;
  $: {
    const counters = $propUpdateCounters;
    propsUpdateCounter = node ? (counters.get(node.id) || 0) : 0;
  }

  $: cookState = node.cookState;
  $: hasError = cookState === 'error' || node.error !== null;
  // A project node's own declared icon wins over Cascade's built-in table,
  // which only knows the stdlib and hands everything else the same cog.
  $: nodeIcon = (() => {
    const mod = moduleName((node as any).modulePath);
    return (mod && $iconByModule[mod]) || getNodeIcon(node.type);
  })();

  // The declared outline (`shape` in the definition). The preview panel keeps
  // its own frame, and a name without a rule below draws the plain box.
  $: nodeShape = hasPreview
    ? 'box'
    : (shapeByModule && $shapeByModule?.[moduleName((node as any).modulePath) ?? '']) || getNodeShape?.(node.type) || 'box';

  /** Per-node colour, set from the palette and stored on the node. Used to group
   *  a pipeline visually — all the density nodes one colour, the signals
   *  another — which is faster to read than any label. */
  $: nodeColor = (node as any).color || null;
  $: isBypassed = node.bypass;
  $: isCookEnabled = node.cook;
  $: isCooking = cookState === 'cooking';
  // Reactive statements to track port changes
  // $graphStructure is referenced so these recompute when ports appear during a
  // cook — see stores/graphStructure.ts.
  function afterStructureChange<T>(version: number, value: T): T {
    void version;
    return value;
  }

  $: inputs = afterStructureChange($graphStructure, node.inputs);
  $: outputs = afterStructureChange($graphStructure, node.outputs);
  // Canvas derives this revision from the graph scheduler. A successful cook
  // commits output values before the scheduler publishes its final state, so
  // re-reading the mutable port here always reflects the latest result.
  $: previewPort = afterStructureChange(cookRevision, outputs[0] ?? null);
  // The preview's cache key is this node's own cook count, not the canvas-wide
  // revision: that one moves on every cook anywhere, and re-fetched every
  // preview on the canvas each time.
  $: previewVersion = afterStructureChange(cookRevision, node.cookInfo?.cookCount ?? 0);
  $: hasPreview = $nodePreviews && previewPort !== null;
  // A drag moves this node through its own motion store, without touching the
  // rest of the canvas. See stores/nodeMotion.ts.
  $: motion = nodeMotion(node.id);
  $: position = afterStructureChange($graphStructure + $motion, node.position);
  $: portLayoutKey = `${inputs.map(p => p.id).join(',')}|${outputs.map(p => p.id).join(',')}|${hasPreview}`;

  // Group variadic inputs by base name, showing only one pill per group
  // Non-variadic inputs are shown individually
  type DisplayPort = {
    type: 'single';
    port: typeof inputs[0];
  } | {
    type: 'variadic';
    baseName: string;
    ports: typeof inputs;  // All ports in the variadic group
    firstPort: typeof inputs[0];  // First port for color/id reference
  };

  // Check if this node has variadic inputs (show list-style UI)
  $: hasVariadicInputs = inputs.some(p => p.variadic);

  $: displayInputs = (() => {
    const result: DisplayPort[] = [];
    const seenVariadicGroups = new Set<string>();

    for (const port of inputs) {
      if (port.variadic) {
        // Extract base name (e.g., "image" from "image_0")
        const match = port.name.match(/^(.+)_\d+$/);
        const baseName = match ? match[1] : port.name;

        if (!seenVariadicGroups.has(baseName)) {
          seenVariadicGroups.add(baseName);
          // Get all ports in this variadic group
          const groupPorts = inputs.filter(p => p.variadic && p.name.startsWith(`${baseName}_`));
          result.push({
            type: 'variadic',
            baseName,
            ports: groupPorts,
            firstPort: groupPorts[0]
          });
        }
      } else {
        result.push({ type: 'single', port });
      }
    }
    return result;
  })();

  // Get connected variadic inputs with their source info
  $: variadicConnections = (() => {
    if (!hasVariadicInputs) return [];

    const connections: Array<{
      portId: string;
      portName: string;
      connectionId: string;
      sourceNodeId: string;
    }> = [];

    for (const port of inputs) {
      if (port.variadic && port.connections.length > 0) {
        for (const conn of port.connections) {
          connections.push({
            portId: port.id,
            portName: port.name,
            connectionId: conn.id,
            sourceNodeId: conn.from.nodeId
          });
        }
      }
    }
    return connections;
  })();

  function handleDisconnect(connectionId: string, e: MouseEvent) {
    e.stopPropagation();
    e.preventDefault();
    dispatch('disconnect', { connectionId });
  }
  
  let isDragging = false;
  let tooltip: {
    name: string; dataType: string; color: string; x: number; y: number;
    type: 'input' | 'output';
    /** What the port is actually carrying, when that can be said usefully. */
    facts: string[];
    /** A bundle lists one field per line. */
    bundle: boolean;
  } | null = null;
  let isEditingName = false;
  let nameInput: HTMLInputElement;
  let tempName = node.id;

  /**
   * Marcus, 2026-09-09: *"when the output of a node is geometry, i need a way
   * to see what exactly that is - add this to the mouseover mode."*
   *
   * Read from the port's live value at hover time rather than tracked
   * reactively: a hover is a question, and computing this for every port of
   * every node on every cook would be work nobody asked for. The value is
   * whatever the last cook left there, which is exactly what the question
   * means.
   */
  function portFacts(value: unknown, port?: unknown): string[] {
    try {
      // A bundle is one port with many fields; the hover is where they are read.
      if ((port as { dataType?: string } | undefined)?.dataType === 'bundle') {
        return bundleFacts(value, declaredBundleFields(port, node));
      }
      return geometryFacts(value);
    } catch {
      // A tooltip must never be the thing that breaks a hover.
      return [];
    }
  }

  /** `bundle · format` names the schema, which is what tells two bundles apart. */
  function bundleTypeLabel(dataType: string, port?: unknown): string {
    const schema = (port as { options?: { schema?: string } } | undefined)?.options?.schema;
    return dataType === 'bundle' && schema ? `bundle · ${schema}` : dataType;
  }

  function showPortTooltip(e: MouseEvent, portName: string, dataType: string, color: string, portType: 'input' | 'output', value?: unknown, port?: unknown) {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();

    // getBoundingClientRect returns viewport coordinates, but since the tooltip
    // is inside the transformed canvas container, we need to convert to container space
    const viewportX = rect.left + rect.width / 2;
    const viewportY = portType === 'input' ? rect.bottom : rect.top;

    // Convert viewport coordinates to container coordinates
    // (accounting for canvas pan and zoom)
    const containerX = (viewportX - canvasTransform.x) / canvasTransform.zoom;
    const containerY = (viewportY - canvasTransform.y) / canvasTransform.zoom;

    // Small offset in container space (2px gap between port and tooltip)
    const offset = 2;
    tooltip = {
      name: portName,
      color,
      x: containerX,
      y: portType === 'input' ? containerY + offset : containerY - offset,
      type: portType,
      facts: portFacts(value, port),
      dataType: bundleTypeLabel(dataType, port),
      bundle: dataType === 'bundle',
    };
  }
  
  function hidePortTooltip() {
    tooltip = null;
  }
  
  function handlePortClick(portId: string, portType: 'input' | 'output', e: MouseEvent) {
    dispatch('portClick', {
      nodeId: node.id,
      portId,
      portType,
      event: e
    });
  }
  
  function handlePortMouseDown(portId: string, portType: 'input' | 'output', e: MouseEvent) {
    // Only handle left mouse button
    if (e.button !== 0) return;
    e.stopPropagation();
    dispatch('portMouseDown', {
      nodeId: node.id,
      portId,
      portType,
      event: e
    });
  }
  
  function handleMouseDown(e: MouseEvent) {
    const target = e.target as HTMLElement;
    // Ports and names own their own gestures. A preview card is otherwise a
    // drag surface, except where its renderer exposes a real control.
    if (target.closest('.port') ||
        target.closest('.node-name-input') ||
        target.closest('.node-name') ||
        (target.closest('.node-preview') && target.closest('button, input, textarea, select, a, summary, [role="button"], [contenteditable="true"]'))) {
      return;
    }
    
    // Prevent text selection while dragging
    e.preventDefault();
    isDragging = true;
    
    dispatch('nodeMouseDown', {
      nodeId: node.id,
      event: e
    });
  }
  
  function handleMouseUp() {
    isDragging = false;
  }
  
  function handleDoubleClick(e: MouseEvent) {
    // Don't open editor if clicking on a port
    if ((e.target as HTMLElement).closest('.port')) {
      return;
    }
    e.stopPropagation();

    // For subnet nodes, dive into them instead of opening code editor
    if (node.isNetwork()) {
      dispatch('diveInto', { node });
    } else {
      dispatch('edit', { node });
    }
  }
  
  function handleKeyDown(portId: string, portType: 'input' | 'output', e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      // Create a synthetic mouse event for the port click handler
      const syntheticEvent = new MouseEvent('click', {
        bubbles: true,
        cancelable: true
      });
      handlePortClick(portId, portType, syntheticEvent);
    }
  }
  
  function handleBypassClick(e: MouseEvent) {
    e.stopPropagation();
    e.preventDefault();
    dispatch('bypassToggle', { nodeId: node.id, event: e });
  }
  
  function handleCookClick(e: MouseEvent) {
    e.stopPropagation();
    e.preventDefault();
    dispatch('cookToggle', { nodeId: node.id, event: e });
  }
  
  /** Hand the node's address to whatever it is dropped on. */
  function handleNameDragStart(event: DragEvent): void {
    // Stop the canvas seeing this as the start of a node move.
    event.stopPropagation();
    if (!event.dataTransfer) return;
    event.dataTransfer.setData('text/plain', node.id);
    event.dataTransfer.effectAllowed = 'copy';
  }

  /**
   * Renaming is a DOUBLE click, and a single click on the name selects the node
   * like a click anywhere else on it.
   *
   * It was a single click until 2026-09-08, and the name label sits in the
   * middle of the node body — so aiming at a node to select it opened the
   * rename editor instead, and a second stray click committed it. Two nodes in
   * `cloud-posters` were renamed that way in one browser session. Nothing
   * warned, because a rename is a legitimate edit; it was only in memory and
   * discarded on reload, which is worse rather than better — the graph on
   * screen stopped matching the file with no indication either way.
   *
   * `stopPropagation` here is what keeps the node's own `dblclick` from also
   * opening the code editor.
   */
  function startEditingName(e: MouseEvent) {
    e.stopPropagation();
    e.preventDefault();
    isEditingName = true;
    tempName = node.id;
    // Focus and select the input after it's rendered
    setTimeout(() => {
      nameInput?.focus();
      nameInput?.select();
    }, 0);
  }
  
  function saveName() {
    if (tempName.trim()) {
      // Remove spaces from the input
      const sanitized = tempName.trim().replace(/\s+/g, '');
      if (sanitized) {
        const actualId = node.rename(sanitized);
        tempName = actualId;
      } else {
        tempName = node.id; // Revert if empty after sanitization
      }
    } else {
      tempName = node.id; // Revert if empty
    }
    isEditingName = false;
  }
  
  function cancelEdit() {
    tempName = node.id;
    isEditingName = false;
  }
  
  function handleNameKeyDown(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      saveName();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cancelEdit();
    }
  }
  
  // A caption set to the right starts beside the last output dot. It stays in
  // the flow, so the node's measured size includes it. The same sums as
  // `estimateNodeSize` in the runtime: 12px dots, 80px pills, 4px between.
  $: captionRight = node.captionSide === 'right' && outputs.length > 0 && !hasPreview;
  $: outputsWidth = outputs.length * 16 - 4;
  $: boxWidth = Math.max(82, outputsWidth, displayInputs.reduce((sum, port) => sum + (port.type === 'variadic' ? 84 : 16), -4));

  function handleNameKeyDownSpan(e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      startEditingName(e as any);
    }
  }
  
  // Update tempName when node.id changes externally
  $: if (node.id && !isEditingName) {
    tempName = node.id;
  }
</script>

<div 
  class="node"
  role="application"
  tabindex="-1"
  aria-label="Node: {node.id}"
  class:selected
  class:error={hasError}
  class:dragging={isDragging}
  class:bypassed={isBypassed}
  class:stale={cookState === 'stale'}
  class:queued={cookState === 'queued'}
  class:cooking={isCooking}
  class:previewing={hasPreview}
  class:focus-neighbour={emphasis === 'neighbour'}
  class:focus-faded={emphasis === 'faded'}
  data-cook-state={cookState}
  style="left: {position.x}px; top: {position.y}px; opacity: {node.bypass ? 0.5 : 1}"
  data-node-id={node.id}
  use:trackPorts={{ geometry: portGeometry, id: node.id, key: portLayoutKey }}
  on:click={(e) => {
    e.stopPropagation();
    dispatch('nodeClick', { event: e });
  }}
  on:mousedown={handleMouseDown}
  on:mouseup={handleMouseUp}
  on:mouseleave={handleMouseUp}
  on:dblclick={handleDoubleClick}
>
  <div class="node-container" class:previewing={hasPreview}>
      <div class="node-content">
        <!-- Input ports (top) -->
        <div class="port-row inputs">
          {#each displayInputs as displayPort}
            {#if displayPort.type === 'single'}
              {@const port = displayPort.port}
              {@const portColor = getPortColor(port)}
              <div
                class="port port-{port.portType}"
                role="button"
                tabindex="0"
                on:click={(e) => handlePortClick(port.id, 'input', e)}
                on:mousedown={(e) => handlePortMouseDown(port.id, 'input', e)}
                on:keydown={(e) => handleKeyDown(port.id, 'input', e)}
                on:mouseenter={(e) => showPortTooltip(e, port.name, port.dataType || 'any', portColor, 'input', shown(port), port)}
                on:mouseleave={hidePortTooltip}
                data-node-id={node.id}
                data-port-id={port.id}
                data-port-type="input"
              >
                <span class="port-dot" style="background-color: {portColor};"></span>
              </div>
            {:else}
              {@const portColor = getPortColor(displayPort.firstPort)}
              {@const connectedCount = displayPort.ports.filter(p => p.connections.length > 0).length}
              {#if hasVariadicInputs}
                <!-- List-style variadic with connections list -->
                <div
                  class="port port-{displayPort.firstPort.portType} variadic"
                  role="button"
                  tabindex="0"
                  on:click={(e) => handlePortClick(displayPort.firstPort.id, 'input', e)}
                  on:mousedown={(e) => handlePortMouseDown(displayPort.firstPort.id, 'input', e)}
                  on:keydown={(e) => handleKeyDown(displayPort.firstPort.id, 'input', e)}
                  on:mouseenter={(e) => showPortTooltip(e, displayPort.baseName, displayPort.firstPort.dataType || 'any', portColor, 'input', shown(displayPort.firstPort))}
                  on:mouseleave={hidePortTooltip}
                  data-node-id={node.id}
                  data-port-id={displayPort.firstPort.id}
                  data-port-type="input"
                  data-variadic-base={displayPort.baseName}
                  data-variadic-ports={displayPort.ports.map(p => p.id).join(',')}
                >
                  <span class="port-pill" style="background-color: {portColor};"></span>
                </div>
              {/if}
            {/if}
          {/each}
        </div>

        <!-- Variadic connections list (between pill and body) -->
        {#if hasVariadicInputs && variadicConnections.length > 0 && (!hasPreview || selected)}
          <div class="variadic-list" role="list" style:max-width={captionRight && node.comment ? `${boxWidth - 4}px` : null} on:mousedown|stopPropagation>
            {#each variadicConnections as conn}
              <div class="variadic-item">
                <span class="variadic-source">{conn.sourceNodeId}</span>
                <button
                  class="variadic-remove"
                  title="Disconnect"
                  on:click={(e) => handleDisconnect(conn.connectionId, e)}
                  on:mousedown|stopPropagation
                >×</button>
              </div>
            {/each}
          </div>
        {/if}

        <div class="body shape-{nodeShape}" class:tinted={!!nodeColor} style={nodeColor ? `--node-fill:${nodeColor}` : ''}>
          <!-- Bypass button (left side) -->
          <button
            class="node-button bypass-button"
            class:active={isBypassed}
            aria-label="Bypass node"
            title="Bypass (B)"
            on:click={handleBypassClick}
            on:mousedown={(e) => e.stopPropagation()}
          >
          </button>

          <!-- Icon / Preview (center) -->
          <span class="node-icon">
            <Icon name={nodeIcon} size={12} strokeWidth={2} />
          </span>

          <!-- Portable carries no badge, per Marcus 2026-09-08. It is the
               unremarkable case — a node that runs either side tells you
               nothing you need while reading a graph, and a marker on almost
               every node is noise rather than information. S and B stay,
               because those are the ones with a consequence. -->
          {#if runsOn === 'server' || runsOn === 'browser'}
            {@const locusLabel = runsOn === 'server' ? 'S' : 'B'}
            {@const locusTitle = runsOn === 'server'
              ? 'Runs on the server'
              : 'Runs in the browser'}
            <span
              class="locus-badge locus-{runsOn}"
              title={locusTitle}
            >{locusLabel}</span>
          {/if}

          <!-- Cook button (right side) -->
          <button
            class="node-button cook-button"
            class:active={isCookEnabled}
            aria-label="Cook node"
            title="Cook (C)"
            on:click={handleCookClick}
            on:mousedown={(e) => e.stopPropagation()}
          >
          </button>
        </div>

        {#if hasPreview && previewPort}
          <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
          <div
            class="node-preview"
            role="region"
            aria-label="Preview of {previewPort.name}"
            on:dblclick|stopPropagation
          >
            <CoreValue
              type={previewPort.dataType || 'any'}
              value={previewPort.value}
              port={previewPort}
              {node}
              mode="compact"
              version={previewVersion}
              readOnly
            />
          </div>
        {/if}

        <!-- Output ports (bottom) -->
        <div class="port-row outputs">
          {#each outputs as port}
            {@const portColor = getPortColor(port)}
            <div
              class="port port-{port.portType}"
              role="button"
              tabindex="0"
              on:click={(e) => handlePortClick(port.id, 'output', e)}
              on:mousedown={(e) => handlePortMouseDown(port.id, 'output', e)}
              on:keydown={(e) => handleKeyDown(port.id, 'output', e)}
              on:mouseenter={(e) => showPortTooltip(e, port.name, port.dataType || 'any', portColor, 'output', shown(port), port)}
              on:mouseleave={hidePortTooltip}
              data-node-id={node.id}
              data-port-id={port.id}
              data-port-type="output"
            >
              <span class="port-dot" style="background-color: {portColor};"></span>
            </div>
          {/each}
        </div>
      </div>

    {#if !hasPreview || selected || isEditingName}
    <div class="label" class:preview-label={hasPreview}>
      {#if isEditingName}
        <input
          type="text"
          class="node-name-input"
          bind:this={nameInput}
          bind:value={tempName}
          on:blur={saveName}
          on:keydown={handleNameKeyDown}
          on:click|stopPropagation
          on:mousedown|stopPropagation
        />
      {:else}
        <!-- The name is the drag handle for the node's address. The node body
             cannot be it: the canvas moves nodes with mouse events, and a
             native HTML5 drag on the same element would fight it for the
             pointer. The name is already a click target for renaming rather
             than a drag target, so it is the one part of a node that is free.
             `text/plain` carries the address, which is the contract the agent
             console reads and the same string that goes in an expression. -->
        <span 
          class="node-name"
          role="button"
          tabindex="0"
          draggable="true"
          on:dragstart={handleNameDragStart}
          on:dblclick={startEditingName}
          on:keydown={handleNameKeyDownSpan}
          title="{node.id} · double-click to rename · drag into the agent console for its path"
        >
          {node.id}
        </span>
      {/if}
    </div>
    {/if}
  </div>
  
  {#if node.comment}
    <div class="comment" class:right={captionRight} style:margin-left={captionRight ? `${(boxWidth + outputsWidth) / 2 + 4}px` : null}>{node.comment}</div>
  {/if}
  
  {#if hasError}
    <div class="error-message">{node.error?.message}</div>
  {/if}
  {#if node.warning}
    <div class="warning-message" title={node.warning}>{node.warning}</div>
  {/if}
</div>

<!-- Port tooltip -->
{#if tooltip}
  <div
    class="port-tooltip port-tooltip-{tooltip.type}"
    class:port-tooltip-bundle={tooltip.bundle}
    style="left: {tooltip.x}px; top: {tooltip.y}px; border-color: {tooltip.color};"
    role="tooltip"
  >
    <span class="tooltip-name">{tooltip.name}</span>
    <span class="tooltip-type" style="color: {tooltip.color};">{tooltip.dataType}</span>
    {#each tooltip.facts as fact}
      <span class="tooltip-fact">{fact}</span>
    {/each}
  </div>
{/if}


<style>
  /* Inside the body, clear of the cook button it used to sit on, and a glyph
     rather than a filled chip: the hue alone says server or browser. */
  .locus-badge {
    position: absolute;
    top: 2px;
    right: 19px;
    width: 9px;
    height: 10px;
    font-size: 8px;
    font-weight: 600;
    line-height: 10px;
    text-align: center;
    letter-spacing: 0;
    pointer-events: auto;
    user-select: none;
  }

  /* Amber for server-side work, blue for in-page. Deliberately quiet: it is a
     property of the node, not an alert about it. */
  .locus-server {
    color: var(--syntax-regexp);
  }

  .locus-browser {
    color: var(--syntax-variable);
  }

  .locus-portable {
    background: var(--status-ok-tint);
    color: var(--status-ok-soft);
  }

  .node {
    position: absolute;
    cursor: move;
    user-select: none;
  }
  
  .node:active,
  .node.dragging {
    cursor: grabbing;
  }
  
  .node.dragging {
    opacity: 0.9;
  }
  
  .node.selected {
    --node-border-color: var(--accent);
  }
  
  .node.error {
    --node-border-color: var(--status-error-strong);
  }

  /* Focus dims the node's content, not the .node itself, which already
     carries an inline opacity for bypass. Levels: --graph-* in theme.css. */
  .node {
    --node-focus-opacity: 1;
  }
  .node.focus-neighbour {
    --node-focus-opacity: var(--graph-node-opacity-neighbour);
  }
  .node.focus-faded {
    --node-focus-opacity: var(--graph-node-opacity-faded);
  }
  .node-container,
  .comment {
    opacity: var(--node-focus-opacity);
    transition: opacity var(--graph-focus-fade, 120ms) ease-out;
  }
  .node.stale .node-container {
    opacity: calc(var(--graph-node-opacity-stale, 0.52) * var(--node-focus-opacity));
  }
  
  .node-container {
    display: flex;
    flex-direction: row;
    align-items: center;
    gap: 8px;
    position: relative;
  }

  .node-container.previewing {
    flex-direction: column;
    align-items: stretch;
    gap: 0;
  }
  
  .node-content {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0;
  }

  .node.previewing .node-content {
    position: relative;
    width: 240px;
  }

  .node-preview {
    width: 240px;
    max-height: 360px;
    box-sizing: border-box;
    overflow: auto;
    padding: 0;
    background: transparent;
    border: 1px solid var(--border);
    border-radius: 6px;
    color: var(--text-primary);
    cursor: move;
    user-select: none;
  }
  
  .port-row {
    display: flex;
    flex-direction: row;
    gap: 4px;
    align-items: center;
    justify-content: center;
    height: 12px;
  }

  .node.previewing .port-row {
    position: absolute;
    left: 0;
    width: 100%;
    z-index: 4;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.1s ease;
  }

  .node.previewing .port-row.inputs { top: -6px; }
  .node.previewing .port-row.outputs { bottom: -6px; }

  .node.previewing:hover .port-row,
  .node.previewing.selected .port-row,
  .node.previewing:focus-within .port-row {
    opacity: 1;
    pointer-events: auto;
  }
  
  .port {
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    width: 12px;
    height: 12px;
    position: relative;
  }

  /* Invisible extended hit area for easier clicking/dragging */
  .port::before {
    content: '';
    position: absolute;
    width: 24px;
    height: 24px;
    border-radius: 50%;
  }

  .port:hover {
    opacity: 0.8;
  }

  /* A hairline ring in the canvas colour keeps a dot legible where a wire
     crosses it, without adding a colour. */
  .port-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    box-shadow: 0 0 0 1.5px var(--surface-void);
    flex-shrink: 0;
    /* Color is set via inline style based on port dataType */
  }

  .port.variadic {
    width: auto;
  }

  .port-pill {
    width: 80px;
    height: 6px;
    border-radius: 3px;
    box-shadow: 0 0 0 1.5px var(--surface-void);
    flex-shrink: 0;
    /* Color is set via inline style based on port dataType */
  }

  /* Variadic connections list */
  .variadic-list {
    display: flex;
    flex-direction: column;
    gap: 1px;
    background: var(--surface-panel);
    border-radius: 3px;
    padding: 2px;
    min-width: 80px;
    max-width: 150px;
  }

  .variadic-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    padding: 2px 4px;
    background: var(--surface-control);
    border-radius: 2px;
    font-size: 9px;
  }

  .variadic-source {
    color: var(--text-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex: 1;
  }

  .variadic-remove {
    width: 14px;
    height: 14px;
    padding: 0;
    margin: 0;
    border: none;
    background: transparent;
    color: var(--text-faintest);
    font-size: 12px;
    line-height: 1;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 2px;
    flex-shrink: 0;
  }

  .variadic-remove:hover {
    background: var(--status-error-strong);
    color: var(--text-on-accent);
  }

  /* The node's own colour arrives as a custom property, never as an inline
     border. An inline style beats any stylesheet rule, so setting the border
     here directly overrode the selected state and the selection outline
     silently vanished the moment a node was given a colour. */
  .body {
    /* Grows to fit its port row rather than clipping it. A node with many
       parameters — render-preview has fourteen inputs — laid its ports out past
       the edge of a fixed 80px box, which read as a broken node. Position is
       relative so the runs-on badge anchors to the box itself and not to the
       wider row that includes the name label. */
    min-width: 80px;
    align-self: stretch;
    position: relative;
    height: 36px;
    background: var(--surface-control);
    border-radius: var(--tl, 5px) var(--tr, 5px) var(--br, 5px) var(--bl, 5px);
    border: 1px solid var(--node-border-color, var(--graph-node-outline, var(--border)));
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0;
    gap: 0;
    margin: 0;
  }

  /* A shape is four corner radii and nothing else, so the border, the tint,
     the selection ring, the cook ring and the two side buttons all follow it.
     16px is the button width: a larger corner would be scaled down there. */
  .shape-pill { --tl: 16px; --tr: 16px; --br: 16px; --bl: 16px; }
  .shape-dome { --tl: 16px; --tr: 16px; }
  .shape-cup { --br: 16px; --bl: 16px; }
  .shape-leaf { --tl: 16px; --br: 16px; }

  .node.previewing .body {
    position: absolute;
    z-index: 3;
    top: 0;
    left: 0;
    width: 240px;
    min-width: 240px;
    height: 20px;
    box-sizing: border-box;
    border: 0;
    border-radius: 6px 6px 0 0;
    background: transparent;
    pointer-events: none;
  }

  .node.previewing .node-icon {
    display: none;
  }

  .node.previewing .locus-badge {
    display: none;
  }

  .node.previewing .node-button {
    width: 14px;
    height: 20px;
    opacity: 0;
    pointer-events: none;
    background: color-mix(in srgb, var(--surface-panel) 88%, transparent);
  }

  .node.previewing:hover .node-button,
  .node.previewing.selected .node-button,
  .node.previewing .node-button:focus-visible {
    opacity: 1;
    pointer-events: auto;
  }

  .node.previewing.selected .body {
    border: 0;
    box-shadow: none;
  }

  .node.previewing.selected .node-preview {
    border-color: var(--accent);
    box-shadow: 0 0 0 2px var(--accent), 0 0 12px var(--accent-tint-strong);
  }

  .node.previewing .variadic-list {
    position: absolute;
    z-index: 5;
    top: -4px;
    left: 50%;
    transform: translate(-50%, -100%);
  }

  /* Cook feedback is its own visual channel. The pseudo-element leaves both
     the authored --node-fill and the selection box-shadow untouched. */
  .node.queued .body::after,
  .node.cooking .body::after {
    content: '';
    position: absolute;
    inset: -4px;
    border: 2px solid var(--accent-cyan-tint-strong);
    border-radius: calc(var(--tl, 5px) + 3px) calc(var(--tr, 5px) + 3px) calc(var(--br, 5px) + 3px) calc(var(--bl, 5px) + 3px);
    pointer-events: none;
  }

  .node.queued .body::after {
    border-style: dashed;
    opacity: 0.55;
  }

  .node.cooking .body::after {
    animation: cascade-cook-pulse 1.15s ease-in-out infinite;
  }

  @keyframes cascade-cook-pulse {
    0%, 100% {
      opacity: 0.45;
      transform: scale(0.98);
    }
    50% {
      opacity: 1;
      transform: scale(1.035);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .node.cooking .body::after {
      animation: none;
      opacity: 1;
    }
  }
  
  /* Selection has to survive whatever colour the node was given, so it is a
     ring outside the border rather than the border itself — a coloured node
     was making the old border-only cue invisible. */
  /* An authored node colour is a hue, not a surface.
     Documents in ~/Documents/Cascade carry colours like #2a3a4a and #4a3a2a,
     chosen against a black canvas. Painted as an opaque fill they were the
     nodes; on a light canvas they read as holes punched in the graph. So the
     authored colour is mixed into whatever the theme's node surface is, at a
     strength the theme sets: full in dark, where it is the fill it was drawn
     as, and a tint in light. The document is never touched, and the author's
     colour coding still means what it meant. */
  .body.tinted {
    background: color-mix(in oklab, var(--node-fill) var(--node-tint-strength, 100%), var(--surface-control));
  }

  .node.selected .body {
    border-color: var(--node-border-color);
    box-shadow: 0 0 0 2px var(--accent), 0 0 12px var(--accent-tint-strong);
  }
  
  .node.error .body {
    border-color: var(--node-border-color);
  }
  
  .node-icon {
    font-size: 12px;
    line-height: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--text-bright);
    flex: 1;
  }
  
  .node-button {
    width: 16px;
    height: 36px;
    border: 0px solid var(--border-strong);
    background: var(--surface-panel);
    border-radius: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    padding: 0;
    margin: 0;
    flex-shrink: 0;
    transition: all 0.1s ease;
  }
  
  .bypass-button {
    border-radius: var(--tl, 5px) 0 0 var(--bl, 5px);
    border-right: none;
  }
  
  .cook-button {
    border-radius: 0 var(--tr, 5px) var(--br, 5px) 0;
    border-left: none;
  }
  
  .node-button:hover {
    background: var(--surface-control);
    border-color: var(--border-dim);
  }
  
  .node-button.active {
    background: var(--accent);
    border-color: var(--accent);
  }
  
  .bypass-button.active {
    background: var(--status-attention);
    border-color: var(--status-attention);
  }
  
  .cook-button.active {
    background: var(--accent);
    border-color: var(--accent);
  }
  
  .button-label {
    font-size: 9px;
    font-weight: 600;
    color: var(--text-bright);
    line-height: 1;
    user-select: none;
  }
  
  .label {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    font-size: 12px;
    color: var(--text-bright);
    white-space: nowrap;
    /* Canvas-coloured halo: a wire passing behind a name no longer strikes
       through it. Long names truncate; the full name is on the tooltip. */
    max-width: 180px;
    text-shadow:
      0 0 2px var(--surface-void),
      0 0 2px var(--surface-void),
      0 0 4px var(--surface-void);
  }

  .label.preview-label {
    align-self: flex-end;
    max-width: 240px;
    padding-right: 2px;
    font-size: 8px;
    color: var(--text-faintest);
    opacity: 0.75;
  }
  
  .node-name {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    /* `grab`, not `text`. The name is the node's one drag handle — the body is
       the move gesture and the ports are the wiring — and a text caret over the
       only draggable part of a node is an affordance pointing the wrong way.
       Matches `.prop-label` and `.parameter-name` in the Inspector, which are
       the same handle for a parameter. Click still renames. */
    cursor: grab;
    user-select: none;
  }
  
  .node-name:hover {
    opacity: 0.8;
  }
  
  .node-name-input {
    background: var(--surface-panel);
    border: 1px solid var(--accent);
    border-radius: 3px;
    color: var(--text-bright);
    font-size: 11px;
    font-weight: 500;
    padding: 2px 4px;
    outline: none;
    min-width: 60px;
    width: auto;
    font-family: inherit;
  }
  
  .node-name-input:focus {
    border-color: var(--accent);
    box-shadow: 0 0 0 1px var(--accent);
  }
  
  
  .comment {
    margin-top: 4px;
    font-size: 11px;
    font-weight: 500;
    color: var(--graph-comment, var(--text-faintest));
    font-style: italic;
  }
  
  /* Up level with the output dots; the canvas gives the node no width to wrap
     in, so it needs its own. */
  .comment.right {
    margin-top: -12px;
    width: max-content;
    max-width: 180px;
  }

  .error-message {
    margin-top: 4px;
    padding: 4px;
    background: var(--status-error-strong);
    color: var(--text-on-accent);
    font-size: 10px;
    border-radius: 2px;
  }

  /* A warning is a note, not a failure: no border change, muted text on a faint tint. */
  .warning-message {
    margin-top: 2px;
    padding: 1px 4px;
    max-width: 180px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text-muted);
    background: var(--status-warn-tint);
    font-size: 9px;
    border-radius: 2px;
  }
  
  .port-tooltip {
    position: absolute;
    pointer-events: none;
    background: var(--surface-panel);
    color: var(--text-bright);
    padding: 4px 10px;
    border-radius: 4px;
    font-size: 11px;
    white-space: nowrap;
    z-index: 10000;
    border: 1px solid;
    box-shadow: 0 2px 8px var(--shadow);
    display: flex;
    gap: 6px;
    align-items: center;
  }

  .tooltip-name {
    font-weight: 500;
  }

  .tooltip-fact {
    display: block;
    font-size: 9px;
    color: var(--text-dim);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .tooltip-type {
    font-size: 10px;
    opacity: 0.9;
  }

  .port-tooltip-bundle {
    flex-wrap: wrap;
    max-width: 360px;
  }

  .port-tooltip-bundle .tooltip-fact {
    flex-basis: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  }

  .port-tooltip-input {
    transform: translate(-50%, 0);
  }

  .port-tooltip-output {
    transform: translate(-50%, -100%);
  }

</style>
