<script lang="ts">
  /**
   * The wires: every connection, the scissors marker under Ctrl-hover and the
   * preview wire while one is dragged. Presentation only. Canvas owns the
   * state and passes it in; nothing here writes back.
   */
  import { wireRole, type computeGraphFocus } from '../graphFocus';
  import { getCanvasHost } from '../host';
  import type { Graph, Connection } from '../types';

  const host = getCanvasHost();
  const { getPortColor, dataTypeColors: DATA_TYPE_COLORS } = host.theme;
  const { nodePreviews } = host.stores;

  type Point = { x: number; y: number };

  export let graph: Graph;
  export let orderedConnections: Connection[];
  export let nodePositionById: Map<string, unknown>;
  export let annotations: unknown;
  export let portGeometryRevision: number;
  export let graphFocus: ReturnType<typeof computeGraphFocus>;
  export let hoveredConnection: { connectionId: string; position: Point } | null;
  export let ctrlPressed: boolean;
  export let connectingFrom: { nodeId: string; portId: string; portType: 'input' | 'output' } | null;
  export let connectingPosition: Point | null;
  export let mousePosition: Point;
  export let transform: { x: number; y: number; zoom: number };
  /** Graph-space wire end; the trailing arguments are reactive inputs only. */
  export let wireEnd: (
    nodeId: string,
    portId: string,
    portType: 'input' | 'output',
    ...deps: unknown[]
  ) => Point | null;

  function isConnectionProcessing(conn: Connection): boolean {
    const target = graph.getNode(conn.to.nodeId);
    return target?.cookState === 'queued' || target?.cookState === 'cooking';
  }
</script>

<svg
  class="connections-layer"
  class:focus-hover={graphFocus.mode === 'hover'}
  style="transform: translate({transform.x}px, {transform.y}px) scale({transform.zoom})"
>
  <!-- Existing connections.
       Ordered so highlighted wires paint LAST. SVG has no z-index — a wire
       at full brightness drawn first still ends up under every dimmed one
       crossing it, which is the opposite of the point. -->
  {#each orderedConnections as conn (conn.id)}
    {@const fromNodePos = nodePositionById.get(conn.from.nodeId)}
    {@const toNodePos = nodePositionById.get(conn.to.nodeId)}
    <!-- Pure arithmetic: node position plus a cached port offset. The
         extra arguments are the reactive inputs the ends depend on. -->
    {@const fromPos = wireEnd(conn.from.nodeId, conn.from.portId, 'output', fromNodePos, annotations, portGeometryRevision)}
    {@const toPos = wireEnd(conn.to.nodeId, conn.to.portId, 'input', toNodePos, annotations, portGeometryRevision)}
    {#if fromPos && toPos}
      {@const fromElement = graph.getElement(conn.from.nodeId)}
      {@const toElement = graph.getElement(conn.to.nodeId)}
      {@const fromNode = fromElement && !(fromElement as any)?.isAnnotation ? fromElement : null}
      {@const toNode = toElement && !(toElement as any)?.isAnnotation ? toElement : null}
      {@const fromAnnotation = (fromElement as any)?.isAnnotation ? fromElement : null}
      {@const fromPort = fromNode?.outputs.find(p => p.id === conn.from.portId) || fromAnnotation?.outputs?.find(p => p.id === conn.from.portId)}
      {@const isActive = !(toNode as any)?.isInputActive || (toNode as any).isInputActive(conn.to.portId)}
      {@const connectionColor = isActive ? (fromPort ? getPortColor(fromPort) : DATA_TYPE_COLORS.any) : DATA_TYPE_COLORS.inactive}
      {@const role = wireRole(conn, graphFocus, hoveredConnection?.connectionId)}
      {@const isHighlighted = role === 'focus'}
      {@const curveOffset = Math.abs(toPos.y - fromPos.y) * 0.5}
      {@const isTrigger = conn.type === 'trigger'}
      {@const isProcessing = isConnectionProcessing(conn)}
      <!-- Invisible wider path for better hit testing -->
      <path
        d="M {fromPos.x} {fromPos.y} C {fromPos.x} {fromPos.y + curveOffset} {toPos.x} {toPos.y - curveOffset} {toPos.x} {toPos.y}"
        fill="none"
        stroke="transparent"
        stroke-width="12"
        class="connection-hit-area"
        style="cursor: {(hoveredConnection?.connectionId === conn.id && ctrlPressed) ? 'pointer' : 'default'};"
      />
      <!-- Visible connection path. The colour is a declaration rather than a
           `stroke` attribute, because a port colour is now a `var(--type-*)`.
           Measured in Chrome 147: a presentation attribute DOES resolve
           `var()` there — a bogus name falls back to `none`, a real one
           paints — so this is not a Chrome bug being worked around. It is
           that a declaration is the form CSS actually specifies for custom
           properties, and the attribute form is browser behaviour nobody
           promised. Same for the preview wire below. -->
      <path
        d="M {fromPos.x} {fromPos.y} C {fromPos.x} {fromPos.y + curveOffset} {toPos.x} {toPos.y - curveOffset} {toPos.x} {toPos.y}"
        fill="none"
        style="stroke: {isHighlighted ? connectionColor : 'var(--graph-wire-idle)'};{$nodePreviews && role === 'idle' ? ' stroke-opacity: 0.4;' : ''}"
        stroke-dasharray={isProcessing ? "8 6" : (isTrigger ? "3 3" : "none")}
        class="connection"
        class:wire-focus={role === 'focus'}
        class:wire-faded={role === 'faded'}
        class:trigger-connection={isTrigger}
        class:processing-connection={isProcessing}
        class:inactive={!isActive}
      />
    {/if}
  {/each}

  <!-- Scissors icon when hovering over connection with Ctrl -->
  {#if hoveredConnection}
    {@const pos = hoveredConnection.position}
    <g transform="translate({pos.x}, {pos.y})">
      <circle class="endpoint-marker" cx="0" cy="0" r="12" stroke-width="1" opacity="0.9" />
      <!-- Scissors icon (simplified SVG path) -->
      <path
        class="endpoint-icon"
        d="M -6,-4 L -6,4 M 6,-4 L 6,4 M -4,-6 L 4,6 M -4,6 L 4,-6"
        stroke-width="1.5"
        stroke-linecap="round"
        fill="none"
      />
    </g>
  {/if}

  <!-- Connection preview (while dragging) -->
  {#if connectingFrom && connectingPosition}
    {@const from = connectingFrom}
    {@const fromElement = graph.getElement(from.nodeId)}
    {@const fromNode = fromElement && !(fromElement as any)?.isAnnotation ? fromElement : null}
    {@const fromAnnotation = (fromElement as any)?.isAnnotation ? fromElement : null}
    {@const fromPort = from.portType === 'output'
      ? (fromNode?.outputs.find(p => p.id === from.portId) || fromAnnotation?.outputs?.find(p => p.id === from.portId))
      : fromNode?.inputs.find(p => p.id === from.portId)}
    {@const previewColor = fromPort ? getPortColor(fromPort) : DATA_TYPE_COLORS.any}
    {@const curveOffset = Math.abs(mousePosition.y - connectingPosition.y) * 0.5}
    {@const isTrigger = from.portType === 'output' && (() => {
      if (!fromNode) return false;
      const port = fromNode.outputs.find(p => p.id === from.portId);
      return port?.portType === 'trigger';
    })()}
    <path
      d="M {connectingPosition.x} {connectingPosition.y} C {connectingPosition.x} {connectingPosition.y + curveOffset} {mousePosition.x} {mousePosition.y - curveOffset} {mousePosition.x} {mousePosition.y}"
      fill="none"
      style="stroke: {previewColor};"
      stroke-width="2"
      stroke-dasharray={isTrigger ? "3 3" : "4 4"}
      class="connection-preview"
    />
  {/if}
</svg>

<style>
  .connections-layer {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
    transform-origin: top left;
    /* Under the nodes (5), not over them. Drawn on top, every wire crossing a
       node struck through its body and its name, and its 12px hit area ate
       clicks and hovers meant for the node. */
    z-index: 4;
    overflow: visible;
  }

  /* Wire levels live in theme.css (--graph-*). Opacity and width are CSS
     rather than attributes so a role change is one class flip and a 120 ms
     transition, never a running animation. */
  .connection {
    pointer-events: stroke;
    cursor: pointer;
    stroke-width: var(--graph-wire-width);
    stroke-linecap: round;
    stroke-opacity: var(--graph-wire-opacity-idle);
    transition:
      stroke-opacity var(--graph-focus-fade) ease-out,
      stroke-width var(--graph-focus-fade) ease-out;
  }

  .connection.wire-focus {
    stroke-width: var(--graph-wire-width-focus);
    stroke-opacity: var(--graph-wire-opacity-focus);
  }

  .connection.wire-faded {
    stroke-opacity: var(--graph-wire-opacity-faded);
  }

  .connections-layer.focus-hover .connection.wire-faded {
    stroke-opacity: var(--graph-wire-opacity-hover-faded);
  }

  .connection.trigger-connection {
    stroke-dasharray: 3 3;
  }

  .connection.inactive {
    opacity: 0.5;
  }

  .connection.processing-connection {
    animation: cascade-connection-flow 0.7s linear infinite;
  }

  @keyframes cascade-connection-flow {
    to {
      stroke-dashoffset: -14;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .connection.processing-connection {
      animation: none;
    }
  }

  .connection-preview {
    pointer-events: none;
    opacity: 0.7;
  }

  .endpoint-marker {
    fill: var(--surface-raised);
    stroke: var(--border-divider);
  }

  .endpoint-icon {
    stroke: var(--text-bright);
  }
</style>
