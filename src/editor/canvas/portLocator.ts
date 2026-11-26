/**
 * Where a port is, in graph space.
 *
 * `wireEnd` is the hot path, pure arithmetic from cached port offsets
 * (../portGeometry). `getPortPosition` is the slower route through the DOM,
 * used for a node that has never been measured and for click-to-connect.
 */
import type { Graph } from '@/nodes/Graph';
import type { Annotation } from '@/nodes/annotations/Annotation';
import { annotationPortOffset, type PortGeometry } from '../portGeometry';

export type PortSide = 'input' | 'output';
export type Point = { x: number; y: number };

export interface PortLocatorDeps {
  graph: () => Graph;
  canvas: () => HTMLElement | undefined;
  transform: () => { x: number; y: number; zoom: number };
  portGeometry: PortGeometry;
}

export function createPortLocator(deps: PortLocatorDeps) {
  /**
   * Port elements by `nodeId\u0000portId`, filled on first lookup.
   *
   * Every wire asks for two port elements on every canvas render, and a
   * canvas-wide attribute querySelector per end was ~690 ms of the 2.5 s
   * startup stall at 100 nodes. An entry is trusted only while the element is
   * still in this canvas and still carries the same ids; a port that unmounted
   * or was re-pointed falls through to the query and is re-cached.
   */
  const portElements = new Map<string, HTMLElement>();

  function getPortElement(nodeId: string, portId: string): HTMLElement | null {
    const canvas = deps.canvas();
    if (!canvas) return null;

    const key = `${nodeId}\u0000${portId}`;
    const cached = portElements.get(key);
    if (cached && cached.isConnected && cached.dataset.nodeId === nodeId
        && cached.dataset.portId === portId && canvas.contains(cached)) {
      return cached;
    }

    const element = canvas.querySelector(`[data-node-id="${nodeId}"][data-port-id="${portId}"]`) as HTMLElement;
    if (element) {
      portElements.set(key, element);
      return element;
    }
    portElements.delete(key);

    // A variadic port: look for the group element whose data-variadic-ports lists it.
    const variadicElements = canvas.querySelectorAll(`[data-node-id="${nodeId}"][data-variadic-ports]`);
    for (const el of variadicElements) {
      const variadicPorts = el.getAttribute('data-variadic-ports');
      if (variadicPorts && variadicPorts.split(',').includes(portId)) return el as HTMLElement;
    }
    return null;
  }

  /** Centre of a port's dot or pill (else of the port element) in graph space. */
  function domCentre(portElement: HTMLElement, canvas: HTMLElement): Point {
    const t = deps.transform();
    const canvasRect = canvas.getBoundingClientRect();
    const rect = (portElement.querySelector('.port-dot, .port-pill') ?? portElement).getBoundingClientRect();
    return {
      x: (rect.left + rect.width / 2 - canvasRect.left - t.x) / t.zoom,
      y: (rect.top + rect.height / 2 - canvasRect.top - t.y) / t.zoom,
    };
  }

  function getPortPosition(nodeId: string, portId: string, portType: PortSide): Point | null {
    const graph = deps.graph();
    const canvas = deps.canvas();
    const element = graph.getElement(nodeId);

    if ((element as any)?.isAnnotation === true) {
      const portElement = getPortElement(nodeId, portId);
      if (portElement && canvas) return domCentre(portElement, canvas);

      // Calculated position: output ports sit at the bottom centre.
      const annotation = element as Annotation | null;
      if (!annotation || !annotation.outputs) return null;
      if (!annotation.outputs.find(p => p.id === portId)) return null;
      const width = annotation.size?.width ?? (annotation.type === 'Text' ? 540 : annotation.type === 'Image' ? 200 : 300);
      const height = annotation.size?.height ?? (annotation.type === 'Text' ? 60 : annotation.type === 'Image' ? 150 : 200);
      return { x: annotation.position.x + width / 2, y: annotation.position.y + height };
    }

    const portElement = getPortElement(nodeId, portId);
    if (!portElement) {
      // Approximate position from the node's layout constants.
      const node = graph.getNode(nodeId);
      if (!node) return null;
      const ports = portType === 'output' ? node.outputs : node.inputs;
      const portIndex = ports.findIndex(p => p.id === portId);
      if (portIndex === -1) return null;

      // Node structure (NodeUI.svelte): port row 12px, body 80x36px, port row 12px.
      // Ports are 12px wide with a 4px gap, centred on the node.
      const portSpacing = 16;
      const nodeWidth = 80;
      const nodeBodyHeight = 36;
      const portRowHeight = 12;
      const centerX = node.position.x + nodeWidth / 2;
      const inputY = node.position.y + portRowHeight / 2;
      const outputY = node.position.y + portRowHeight + nodeBodyHeight + portRowHeight / 2;
      const startX = centerX - (ports.length * portSpacing) / 2 + portSpacing / 2;
      return { x: startX + portIndex * portSpacing, y: portType === 'input' ? inputY : outputY };
    }

    return domCentre(portElement, canvas!);
  }

  /**
   * A wire end in graph space, without reading layout.
   *
   * Nodes: position plus the port's measured offset (../portGeometry).
   * Annotations: position plus the bottom-centre offset their templates use.
   * Only a node that has never been measured, which is the first render
   * after it mounts, falls back to the DOM; its ResizeObserver report then
   * measures it and re-derives the wires. The trailing arguments are unused
   * here and exist so the template re-evaluates when they change.
   */
  function wireEnd(nodeId: string, portId: string, portType: PortSide, ..._deps: unknown[]): Point | null {
    const element = deps.graph().getElement(nodeId);
    if (!element) return null;
    if ((element as any).isAnnotation === true) {
      const annotation = element as Annotation;
      if (!annotation.outputs?.some(p => p.id === portId)) return null;
      const offset = annotationPortOffset(annotation as any);
      return { x: annotation.position.x + offset.dx, y: annotation.position.y + offset.dy };
    }
    const offset = deps.portGeometry.offset(nodeId, portId);
    if (offset) return { x: element.position.x + offset.dx, y: element.position.y + offset.dy };
    return getPortPosition(nodeId, portId, portType);
  }

  return { getPortElement, getPortPosition, wireEnd };
}
