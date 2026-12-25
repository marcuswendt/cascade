/**
 * Cut, copy and paste on the canvas, minus the Svelte state.
 *
 * Canvas keeps the selection variables and the history call; this builds the
 * clipboard payload from a selection and replays one into the graph.
 */
import type { Graph, CanvasAnnotation, Node, CanvasController as StudioGraphController } from '../types';

export interface ClipboardSelection {
  nodes: Node[];
  annotations: CanvasAnnotation[];
}

/** True while focus is in a text field, where cut/copy/paste belong to the field. */
export function focusInTextField(): boolean {
  const target = document.activeElement as HTMLElement | null;
  return !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA');
}

/** The selected nodes and annotations that still exist in the graph. */
export function collectClipboardSelection(
  graph: Graph,
  selectedNodes: string[],
  selectedAnnotations: string[],
  selectedAnnotation: string | null,
): ClipboardSelection {
  const nodes: Node[] = [];
  const annotations: CanvasAnnotation[] = [];
  for (const id of selectedNodes) {
    const node = graph.getNode(id);
    if (node) nodes.push(node);
  }
  const annotationIds = selectedAnnotations.length > 0
    ? selectedAnnotations
    : selectedAnnotation ? [selectedAnnotation] : [];
  for (const id of annotationIds) {
    const annotation = graph.getAnnotation(id);
    if (annotation) annotations.push(annotation);
  }
  return { nodes, annotations };
}

/** Clipboard JSON: the nodes, the connections between them, and the annotations. */
export function buildClipboardPayload(graph: Graph, type: 'cascade/cut' | 'cascade/copy', selection: ClipboardSelection) {
  const ids = new Set(selection.nodes.map(n => n.id));
  return {
    type,
    // The graph, not the node, writes a colour on save, so add it here too.
    nodes: selection.nodes.map(node => node.color ? { ...node.toJSON(), color: node.color } : node.toJSON()),
    connections: graph.connections.filter(conn => ids.has(conn.from.nodeId) && ids.has(conn.to.nodeId)),
    annotations: graph.toJSON().annotations?.filter((annotation: any) => selection.annotations.some(item => item.id === annotation.id)),
  };
}

/** Point `ch("../oldId/x")`, `chs` and `chv` references at the pasted copies. */
function remapExpressionIds(expression: string, nodeIdMap: Map<string, string>): string {
  let expr = expression;
  nodeIdMap.forEach((newId, oldId) => {
    const patterns = [
      new RegExp(`(ch[sv]?\\s*\\(\\s*['"][^'"]*/)${oldId}(/[^'"]*['"]\\s*\\))`, 'g'),
      new RegExp(`(ch[sv]?\\s*\\(\\s*['"]\\.\\./)${oldId}(['"]\\s*\\))`, 'g'),
    ];
    for (const pattern of patterns) expr = expr.replace(pattern, `$1${newId}$2`);
  });
  return expr;
}

export interface PasteContext {
  graph: Graph;
  studioGraph: StudioGraphController;
  currentNetwork: Node | null;
  addChildToNetwork: (parent: Node, child: Node) => void;
}

const PASTE_OFFSET = 50;

/**
 * Replay clipboard data into the graph at an offset, with fresh ids: nodes,
 * their props (expressions remapped), the connections between them, and the
 * annotations. Returns the new nodes.
 */
export async function pasteClipboardData(ctx: PasteContext, clipboardData: any): Promise<Node[]> {
  const { graph, studioGraph, currentNetwork, addChildToNetwork } = ctx;
  const nodeIdMap = new Map<string, string>();
  const newNodes: Node[] = [];

  if (clipboardData.nodes && clipboardData.nodes.length > 0) {
    for (const nodeData of clipboardData.nodes) {
      // Position is serialized as [x, y] array in toJSON()
      const posX = Array.isArray(nodeData.position) ? nodeData.position[0] : nodeData.position.x;
      const posY = Array.isArray(nodeData.position) ? nodeData.position[1] : nodeData.position.y;
      const newNode = graph.addNode(nodeData.type, { x: posX + PASTE_OFFSET, y: posY + PASTE_OFFSET });

      // addNode made a temp id; the old id is excluded from the uniqueness check.
      const oldId = newNode.id;
      const newId = graph.generateUniqueNodeId(nodeData.id, oldId);
      nodeIdMap.set(nodeData.id, newId);
      studioGraph.renameElement(oldId, newId);

      newNode.code = nodeData.code || '';
      newNode.comment = nodeData.comment || '';
      if (nodeData.captionSide) newNode.captionSide = nodeData.captionSide;
      newNode.bypass = nodeData.bypass || false;
      if (nodeData.color) newNode.color = nodeData.color;

      if (currentNetwork) graph.reparentElement(newNode, currentNetwork);
      newNodes.push(newNode);

      // Execute the node to initialize ports
      if (newNode.code) {
        try {
          await graph.execute(newNode);
        } catch (e) {
          console.warn('Failed to execute pasted node:', e);
        }
      }
    }

    // Props after all nodes exist, so expression paths can be remapped.
    for (let i = 0; i < clipboardData.nodes.length; i++) {
      const nodeData = clipboardData.nodes[i];
      const newNode = newNodes[i];
      if (!nodeData.props) continue;
      for (const [key, propData] of Object.entries<any>(nodeData.props)) {
        if (!newNode.props[key]) continue;
        // Expression data format: { value, expression }
        if (propData && typeof propData === 'object' && 'expression' in propData) {
          newNode.props[key] = {
            ...newNode.props[key],
            value: propData.value,
            expression: remapExpressionIds(propData.expression as string, nodeIdMap),
          };
        } else {
          newNode.updateProp(key, propData);
        }
      }
    }
  }

  // Connections between the pasted nodes, under their new ids
  for (const conn of clipboardData.connections ?? []) {
    const fromId = nodeIdMap.get(conn.from.nodeId);
    const toId = nodeIdMap.get(conn.to.nodeId);
    if (!fromId || !toId) continue;
    const fromNode = graph.getNode(fromId);
    const toNode = graph.getNode(toId);
    if (!fromNode || !toNode) continue;
    const fromPort = fromNode.outputs.find(p => p.id === conn.from.portId);
    const toPort = toNode.inputs.find(p => p.id === conn.to.portId);
    if (fromPort && toPort) graph.connect(fromPort, toPort);
  }

  // Frame membership goes through the same id map as its copied contents.
  const annotationCopies = clipboardData.annotations || [];
  const annotationIdMap = new Map<string, string>(annotationCopies.map((item: any) => [item.id, `annotation_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`]));
  const translate = (point: { x: number; y: number } | [number, number]) => ({
    x: (Array.isArray(point) ? point[0] : point.x) + PASTE_OFFSET,
    y: (Array.isArray(point) ? point[1] : point.y) + PASTE_OFFSET,
  });
  for (const annotationData of annotationCopies) {
    const newId = annotationIdMap.get(annotationData.id)!;
    const position = annotationData.position;
    graph.addAnnotation({
      ...annotationData,
      id: newId,
      parent: undefined,
      position: translate(Array.isArray(position) ? { x: position[0], y: position[1] } : position),
      endPosition: annotationData.endPosition ? translate(annotationData.endPosition) : undefined,
      // A link to a copied element follows the copy; to anything else, the original.
      from: annotationData.from && (nodeIdMap.get(annotationData.from) || annotationIdMap.get(annotationData.from) || annotationData.from),
      to: annotationData.to && (nodeIdMap.get(annotationData.to) || annotationIdMap.get(annotationData.to) || annotationData.to),
      points: annotationData.points?.map(translate),
      containedElements: annotationData.containedElements?.flatMap((id: string) => {
        const mapped = nodeIdMap.get(id) || annotationIdMap.get(id);
        return mapped ? [mapped] : [];
      }),
    });
    if (currentNetwork) addChildToNetwork(currentNetwork, graph.getAnnotation(newId)!);
  }

  return newNodes;
}
