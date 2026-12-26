/**
 * Creating a node from the Create menu: where it goes, how a custom or
 * project node is compiled and initialised, and what the previous selection is
 * wired into. Canvas keeps the history, viewport pan and selection.
 */
import type { Graph, Node } from '../types';
import type { CanvasNodeModules } from '../host';

/**
 * Auto-connect selected nodes/annotations to a newly created node.
 * For variadic inputs: connects all selected sources.
 * For regular inputs: connects sources in order to available inputs.
 * A refused wire is skipped; the first refusal comes back.
 */
export function autoConnectSelectedNodes(graph: Graph, sourceNodes: Node[], targetNode: Node): Error | null {
  // Prefer the port named 'output', otherwise the first output
  const sourceOutputs = sourceNodes
    .map(node => node.outputs.find(p => p.name === 'output') || node.outputs[0])
    .filter(Boolean);
  if (sourceOutputs.length === 0) return null;
  let refused: Error | null = null;

  const connect = (output: any, input: any) => {
    if (!input || !output) return;
    try {
      graph.connect(output, input);
    } catch (err) {
      refused ??= err as Error;
    }
  };

  if (targetNode.variadic) {
    sourceOutputs.forEach((output, index) => {
      targetNode.syncVariadicPorts();
      connect(output, targetNode.getVariadicInputs()[index]);
    });
  } else {
    // Regular inputs: non-hidden and unconnected
    const availableInputs = targetNode.inputs.filter(p => p.connections.length === 0 && !p.options?.hidden);
    sourceOutputs.forEach((output, index) => connect(output, availableInputs[index]));
  }
  return refused;
}

const BELOW_GAP = 90;

/**
 * Where a new node goes: below the selected one, aligned to it.
 *
 * Marcus, 2026-09-07: "make these graphs naturally flow better visually."
 * Cascade graphs read top to bottom — a source at the top, a render at the
 * bottom — so the next node almost always belongs under the current one,
 * and the old diagonal nudge left a staircase to tidy up by hand.
 * Left-aligned rather than centred, because a column of aligned nodes is
 * what makes the flow legible.
 *
 * Whatever the starting point, two nodes never stack on the same spot: step
 * down until the slot is clear rather than sideways.
 */
export function placeNewNode(graph: Graph, start: { x: number; y: number }, anchor: Node | null): { x: number; y: number } {
  let x = start.x;
  let y = start.y;
  if (anchor) {
    x = anchor.position.x;
    y = anchor.position.y + BELOW_GAP;
  }
  const tolerance = 50;
  let guard = 0;
  while (guard < 64 && graph.nodes.some(node =>
    Math.abs(node.position.x - x) < tolerance && Math.abs(node.position.y - y) < tolerance)) {
    y += BELOW_GAP;
    guard += 1;
  }
  return { x, y };
}

/**
 * Initialise a freshly added node. Returns 'project' for an instance of an
 * existing project module (nothing else to do), 'ready' otherwise.
 */
export async function initializeNewNode(
  graph: Graph,
  newNode: Node,
  nodeType: string,
  customCode: string | undefined,
  modules: CanvasNodeModules,
): Promise<'project' | 'ready'> {
  const { getNodeClass, loadProjectModule, loadEmbeddedModule, adaptModule } = modules;
  // Class-based nodes (stdlib) are already initialized by their constructor.
  // Custom nodes need code and compilation.
  const isClassBased = getNodeClass(nodeType) !== null;

  // A `project.*` type is an *instance of a module that already exists* on
  // disk, not a new custom node. Falling through to the branch below gave it
  // the blank-node template and compiled that as embedded code, so adding a
  // second brand-orb from the Create menu produced "node is not defined" and
  // "Failed to initialize node: {}" beside three working instances of the
  // same module. Wired the way Graph.fromJSON wires the ones already in the
  // document: module path, project source, and no code of its own, because
  // the real content lives in nodes/<Name>/index.ts.
  if (!isClassBased && nodeType.startsWith('project.')) {
    (newNode as any).modulePath = nodeType;
    (newNode as any).sourceType = 'project';
    newNode.code = '';
    try {
      newNode.resetPortTracking();
      const compiled = await loadProjectModule(nodeType);
      // Same dispatch Graph.fromJSON uses, so a node added from the Create
      // menu cooks exactly as the ones already in the document do — a
      // definition-v1 module through the definition adapter, a dynamic one
      // through execute(node, graph).
      newNode.setFunction(adaptModule(newNode, nodeType, compiled));
      newNode.markDirty();
    } catch (error) {
      console.error(`Failed to load project module ${nodeType}:`, error);
    }
    return 'project';
  }

  if (!isClassBased) {
    // Custom node: custom config code if provided, otherwise the default template
    const defaultCode = customCode || getDefaultNodeCode(nodeType, modules);
    newNode.code = defaultCode;

    // Register custom node with module resolver for proper serialization
    if (nodeType.startsWith('local.')) {
      graph.moduleResolver.createEmbeddedModule(nodeType, defaultCode, 'user');
    }

    // Compile and execute the node code to initialize props and ports
    try {
      newNode.resetPortTracking();
      const compiled = await loadEmbeddedModule(defaultCode);
      newNode.setFunction(adaptModule(newNode, nodeType, compiled));

      // shouldExecute() checks if a node is cooking when there are other
      // cooking nodes, so make it executable (not bypassed, temporarily cooking)
      const wasBypassed = newNode.bypass;
      const wasCooking = newNode.cook;
      if (wasBypassed) newNode.setBypass(false);
      if (!wasCooking) newNode.setCook(true);

      // Execute the node code to define props
      await graph.execute(newNode);

      if (wasBypassed) newNode.setBypass(true);
      if (!wasCooking) newNode.setCook(false);

      newNode.cleanupUnusedPorts();

      // Force reactivity for inputs/outputs and props. This must happen BEFORE
      // selecting the node so the inspector sees the props: a completely new
      // props object so Svelte detects the change.
      newNode.inputs = [...newNode.inputs];
      newNode.outputs = [...newNode.outputs];
      newNode.props = { ...newNode.props };
      newNode.markDirty();
    } catch (err) {
      console.error('Failed to initialize node:', err);
      newNode.error = err as Error;
    }
  }
  return 'ready';
}

/** The default code template for a custom node. */
export function getDefaultNodeCode(type: string, modules: Pick<CanvasNodeModules, 'packagePathToType'>): string {
  const shortType = modules.packagePathToType(type);
  // `export function execute(node, graph)`, not top-level statements. The
  // previous template declared its ports at module top level, which is the
  // pre-ESM shape: the loader imports a real module now and requires that
  // export, so `node` was genuinely undefined and a brand-new custom node
  // failed with "node is not defined" the moment it was created. Kept in step
  // with the identical template in CodeEditor.svelte.
  return `// ${shortType} - Custom Node
//
// Ports and parameters are declared inside execute(); it runs once to discover
// them and again whenever the node cooks.
export function execute(node, graph) {
  const input = node.in('input', null).value;

  const value = node.param('value', 1.0, { min: 0, max: 10, step: 0.1, type: 'float' }).value;

  const output = node.out('output');
  output.setValue(input ?? value);
}
`;
}
