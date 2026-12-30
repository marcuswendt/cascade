<script lang="ts">
  import { onMount, onDestroy, tick } from 'svelte';
  import DockviewContainer from './editor/dockview/DockviewContainer.svelte';
  import MenuBar from './editor/MenuBar.svelte';
  import NodePanel from './editor/NodePanel.svelte';
  import { dockviewStore } from './editor/dockview/dockview-store.svelte';
  import { editorSelection, editorViewOutput, modeFromSearch, studioMode, urlWithMode, type PageMode, type StudioMode } from './editor/editorMode';
  import { setEditorSceneHost } from './editor/editorStorage';
  import { frozenStudio, frozenStudioReady } from './editor/frozenStudio';
  import { editorKeyAllowed } from './editor/editorChrome';
  import { cascade } from '@/engine/cascade';
  import { parseDeepLink, frameInRange } from './utils/deepLink';
  import { currentDerivative, withDerivative } from './engine/derivativeScope';
  import { setCurrentFrame } from './editor/stores/frameStore';
  import { settingsDialogRequest, clearSettingsDialogRequest } from './editor/stores/uiEventStore';
  import { loadExecutionLocus } from './editor/stores/executionLocus';
  import { bumpGraphStructure } from './editor/stores/graphStructure';
  import { watchNodeSources } from './engine/nodeSourceWatch';
  import { canvasEdit, canvasSaved } from './editor/stores/canvasEdits';
  import { authoredFingerprint, documentFingerprint, watchGraphDocument } from './editor/graphDocumentWatch';
  import { ProjectGraphDocument, readProjectGraph, type ProjectGraph } from './editor/projectGraphApi';
  import { registerStudioDocumentBridge } from './editor/studioDocumentBridge';
  import { watchBuild } from './editor/buildWatch';
  import CookStatusStrip from './editor/CookStatusStrip.svelte';
  import type { CookStatus } from '@/nodes/CookScheduler';
  import { paintViewedFirst, pointerParameterGesture } from './editor/stores/viewedFirstCook';

  // Lazy-loaded dialog components
  let SettingsDialog: any = null;
  let VersionHistoryDialog: any = null;
  let SaveConflictDialog: any = null;
  let ColorPalette: any = null;
  let OpenGraphDialog: any = null;
  let openGraphOpen = false;
  let ProjectSettings: any = null;

  async function loadOpenGraphDialog() {
    if (!OpenGraphDialog) {
      const module = await import('./editor/OpenGraphDialog.svelte');
      OpenGraphDialog = module.default;
    }
  }

  async function loadVersionHistoryDialog() {
    if (!VersionHistoryDialog) {
      const module = await import('./editor/VersionHistoryDialog.svelte');
      VersionHistoryDialog = module.default;
    }
  }

  async function loadColorPalette() {
    ColorPalette ??= (await import('./editor/components/ColorPalette.svelte')).default;
  }

  async function loadSettingsDialog() {
    if (!SettingsDialog) {
      const module = await import('./editor/SettingsDialog.svelte');
      SettingsDialog = module.default;
    }
  }
  async function loadProjectSettingsDialog() {
    if (!ProjectSettings) ProjectSettings = (await import('./editor/panels/ProjectSettings.svelte')).default;
  }
  import { serializeGraph, saveGraphWithPicker, loadGraphFromFile, triggerFileInput, removeExtension } from '@/utils/fileSystem';
  import { Graph } from '@/nodes/Graph';
  import { Node } from '@/nodes/Node';
  import { GraphEditorAdapter } from './editor/GraphEditorAdapter';
  import { graphReplaced } from './editor/loadedValues';
  import { StudioGraphController } from './editor/StudioGraphController';
  import { incrementPropUpdateCounter } from './editor/stores/propUpdateStore';
  import { selectedNodeIds, selectedNodesOf } from './editor/stores/selectionStore';
  import {
    recordSnapshotImmediate,
    popUndo,
    popRedo,
    clearHistory,
    canUndo,
    canRedo,
    type GraphSnapshot
  } from './editor/stores/historyStore';

  let presentationMode = false;
  /** Studio or Editor mode (`?mode=editor`): one dock, groups hidden or shown. `?mode=gallery` draws the presets over Editor mode. */
  const defaultMode: PageMode = frozenStudio() ? frozenStudio()!.mode ?? 'editor' : 'studio'; // an export opens on what it was built with
  const openedOn = modeFromSearch(window.location.search, defaultMode);
  let gallery = openedOn === 'gallery';
  let mode: StudioMode = openedOn === 'gallery' ? 'editor' : openedOn;
  studioMode.set(mode);
  let GalleryView: any = null;
  $: if (gallery && !GalleryView) void import('./editor/GalleryView.svelte').then(module => { GalleryView = module.default; });
  /** Leave the Gallery for Editor mode, or come back to it. */
  function setGallery(open: boolean): void {
    if (open) setMode('editor');
    gallery = open;
    history.replaceState(history.state, '', urlWithMode(window.location.href, open ? 'gallery' : mode, defaultMode));
  }

  function setMode(next: StudioMode): void {
    if (next === mode) return;
    mode = next;
    studioMode.set(next);
    activeLibrary = activeCategory = nodePanelFixedPosition = null;
    colorPaletteOpen = false;
    editorSelection.set(null);
    // Editor mode opens on the declared output, whatever was picked in Studio; the pick comes back with Studio.
    if (next === 'editor') {
      studioPick = selectedNode?.id ?? null;
      selectedNode = selectedAnnotation = null;
    } else selectedNode = (studioPick ? graph?.getNode(studioPick) : null) ?? selectedNode;
    history.replaceState(history.state, '', urlWithMode(window.location.href, next, defaultMode));
  }
  let studioPick: string | null = null;
  /** The brand derivative this app was opened as (`?derivative=<id>`), or null. */
  let derivative: import('./editor/DerivativeBadge.svelte').Derivative | null = null;
  let DerivativeBadge: any = null;
  let activeLibrary: string | null = null;
  let activeCategory: string | null = null;
  let selectedNode: Node | null = null;
  let selectedAnnotation: string | null = null;
  let inspectorWasVisible = false;
  
  $: inspectorIsVisible = selectedNode !== null || selectedAnnotation !== null;
  $: shouldSkipAnimation = inspectorWasVisible && inspectorIsVisible;
  $: inspectorWasVisible = inspectorIsVisible;
  let nodePanelFixedPosition: { x: number; y: number } | null = null; // For dropdown menu positioning
  let activeTool = 'select';
  let mousePosition = { x: 0, y: 0 };
  let globalMousePosition = { x: 0, y: 0 }; // Track mouse position globally
  let settingsDialogOpen = false;
  let projectSettingsOpen = false;
  let graph: Graph | undefined = undefined;
  const studioGraph = new StudioGraphController(() => graph);
  // Editor mode has no graph canvas to click, so the viewer shows the node the
  // editor declares as its view output (or its first output) until one is picked.
  $: if (mode === 'editor' && graph && !selectedNode && !selectedAnnotation) {
    const viewNode = declaredViewNode();
    if (viewNode) selectedNode = viewNode;
  }
  /** The node whose output the editor declares as its picture. */
  const declaredViewNode = () => graph?.getNode(editorViewOutput(graph.editor)?.node ?? '') ?? null;
  let isGraphLoading = true;
  let subscribedGraph: Graph | undefined;
  let unsubscribeCookStatus: (() => void) | undefined;
  let uninstallViewedFirst: (() => void) | undefined;
  let parameterGesture: ReturnType<typeof pointerParameterGesture> | undefined;
  let cookStatus: Readonly<CookStatus> = {
    phase: 'idle',
    pass: 0,
    total: 0,
    completed: 0,
    currentNode: null,
    startedAt: null,
    elapsed: 0
  };

  // Scheduler progress is the graph-level source of truth. Rebind whenever a
  // document replaces the Graph instance and keep no parallel cook state here.
  $: if (graph !== subscribedGraph) {
    unsubscribeCookStatus?.();
    subscribedGraph = graph;
    // Hand the graph to the engine context, and this is load-bearing rather
    // than tidy. `cascade.setGraph()` was called in exactly one place in the
    // whole codebase — the offline frame renderer — so in Studio the context's
    // graph stayed null, `markTimeDependentDirty()` hit its `if (!this._graph)
    // return` and marked nothing, and scrubbing the timeline recooked nothing
    // at all. The expression badge still updated, because it evaluates against
    // the node directly, which made it look as though evaluation worked and
    // only the render was stale. It also hands the graph to the expression
    // engine, so `ch()` paths resolve — they could not have either.
    if (graph) cascade.setGraph(graph);
    cookStatus = graph?.scheduler.status ?? {
      phase: 'idle',
      pass: 0,
      total: 0,
      completed: 0,
      currentNode: null,
      startedAt: null,
      elapsed: 0
    };
    unsubscribeCookStatus = graph?.scheduler.subscribe(status => {
      cookStatus = status;
    });
    // The Viewer's node paints before anything downstream of it cooks, and a
    // held slider cooks only what is on screen (stores/viewedFirstCook.ts).
    uninstallViewedFirst?.();
    parameterGesture ??= pointerParameterGesture();
    uninstallViewedFirst = graph ? paintViewedFirst(graph, { gesture: parameterGesture }) : undefined;
  }

  onDestroy(() => {
    unsubscribeCookStatus?.();
    uninstallViewedFirst?.();
    parameterGesture?.dispose();
    graph?.closeTextures();
  });
  let documentName = 'Untitled';
  let currentFilePath: string | null = null;
  // Set when the graph was opened from the `cascade` server (the project's own
  // .cascade file). Save writes back to it through the API; cleared the moment
  // the editor moves to any other document, so an unrelated graph can never
  // overwrite the project file.
  let projectDocument: ProjectGraphDocument | null = null;
  let projectGraphFile: string | null = null; // projectDocument's file, assigned with it: event handlers read it at once
  let versionHistoryOpen = false;
  let buildIsStale = false;
  /** Set when a loaded graph needs project nodes this server cannot compile. */
  let projectMismatch: { missing: string[]; root: string; hint: string } | null = null;
  let missingProjectCredentials: string[] = [];
  let projectManifestName = '';
  let colorPaletteOpen = false;

  /**
   * Paint the selected nodes. Stored on the node and saved with the graph, so a
   * grouping survives the file — the point is to make a pipeline readable
   * tomorrow, not just for the rest of this session.
   */
  function applyNodeColor(color: string | null) {
    if (!graph) return;
    const targets = selectedNodesOf(graph, $selectedNodeIds, selectedNode);
    if (targets.length === 0) return;
    recordHistory();
    targets.forEach((n: any) => {
      if (color) n.color = color;
      else delete n.color;
    });
    graph.elements = [...graph.elements];
    hasUnsavedChanges = true;
    updateWindowTitle();
  }
  let hasUnsavedChanges = false;
  /** `authoredFingerprint` of the open graph when it was loaded or last saved. */
  let savedFingerprint = '';

  /** The open graph is what is on disk; `body` is its serialisation when that is at hand. */
  function markSaved(body = graph ? serializeGraph(graph) : ''): void {
    hasUnsavedChanges = false;
    canvasSaved();
    savedFingerprint = body && authoredFingerprint(JSON.parse(body));
  }

  /** Whether anything would be lost by replacing the open graph, including an edit that set no flag. */
  const isEdited = (): boolean => hasUnsavedChanges || !!$canvasEdit
    || (!!graph && authoredFingerprint(JSON.parse(serializeGraph(graph))) !== savedFingerprint);

  /** Name the document that is open now. `project` is null when it is not one of the project's own files. */
  function setDocument(name: string, path: string | null, project: ProjectGraphDocument | null, unsaved = false): void {
    documentName = name;
    currentFilePath = path;
    projectDocument = project;
    projectGraphFile = project?.file ?? null;
    if (unsaved) hasUnsavedChanges = true;
    else markSaved();
    updateWindowTitle();
  }

  // Computed display name with dirty indicator
  // Show * for unsaved changes OR new files that haven't been saved yet
  $: displayName = (hasUnsavedChanges || $canvasEdit || currentFilePath === null) ? `${documentName} *` : documentName;

  function togglePresentationMode() {
    presentationMode = !presentationMode;
    if (presentationMode) {
      activeLibrary = null;
      activeCategory = null;
    }
  }
  
  function handleLibraryToggle(libraryId: string | null) {
    activeLibrary = libraryId;
    activeCategory = null; // Reset category when library changes
  }
  
  function handleCategorySelect(e: CustomEvent<{ libraryId: string; categoryId: string }>) {
    activeLibrary = e.detail.libraryId;
    activeCategory = e.detail.categoryId;
  }
  
  function handleLibrarySelect(e: CustomEvent<{ libraryId: string }>) {
    activeLibrary = e.detail.libraryId;
    activeCategory = null;
  }
  
  function handleToolChange(tool: string) {
    activeTool = tool;
  }
  
  let canvasRef: any = null;
  let dockviewContainerRef: any = null;

  function handleAddNode(e: CustomEvent<{ type: string; libraryId: string | null; categoryId: string | null; customConfig?: { name: string; modulePath: string; baseClass: string; code: string } }>) {
    if (dockviewContainerRef && dockviewContainerRef.addNode) {
      dockviewContainerRef.addNode({
        type: e.detail.type,
        category: e.detail.categoryId,
        customConfig: e.detail.customConfig
      });
    }
    activeLibrary = null;
    activeCategory = null;
  }
  
  function handleNodeSelect(node: Node | null) {
    selectedNode = node;
    if (node) {
      selectedAnnotation = null;
    }
  }
  
  function handleAnnotationSelect(e: CustomEvent<{ annotationId: string | null }>) {
    selectedAnnotation = e.detail.annotationId;
    if (e.detail.annotationId) {
      selectedNode = null;
    }
  }

  function handleMenuAction(action: string) {
    switch (action) {
      // File menu
      case 'new':
        handleNewProject();
        break;
      case 'open':
        /**
         * The server's graphs first, the laptop's second.
         *
         * This used to go straight to the browser's file picker, which lists
         * the machine in front of you — and Marcus opened it from Goa while
         * the project sat in London, with three of his four graphs
         * unreachable. `handleOpenProject` is still here, behind "Open from
         * this computer…", because a graph that really is local is a real case.
         */
        loadOpenGraphDialog().then(() => openGraphOpen = true);
        break;
      case 'save':
        handleSave();
        break;
      case 'versionHistory':
        if (!projectGraphFile) {
          alert('Version history is for a project opened by the cascade CLI — this document has none.');
          break;
        }
        loadVersionHistoryDialog().then(() => versionHistoryOpen = true);
        break;
      case 'saveAs':
        handleSaveAs();
        break;
      case 'duplicate':
        handleDuplicate();
        break;
      case 'openScene':
        handleOpenScene();
        break;
      case 'saveScene':
        handleSaveScene();
        break;
      case 'settings':
        loadSettingsDialog().then(() => settingsDialogOpen = true);
        break;
      case 'projectSettings':
        loadProjectSettingsDialog().then(() => projectSettingsOpen = true);
        break;
      case 'about':
        alert('Cascade - Visual Programming Framework\nVersion 1.0.0');
        break;

      // Edit menu
      case 'undo':
        handleUndo();
        break;
      case 'redo':
        handleRedo();
        break;
      case 'selectAll':
        if (dockviewContainerRef?.selectAll) {
          dockviewContainerRef.selectAll();
        }
        break;
      case 'deselectAll':
        if (dockviewContainerRef?.deselectAll) {
          dockviewContainerRef.deselectAll();
        }
        selectedNode = null;
        selectedAnnotation = null;
        break;
      case 'delete':
        if (dockviewContainerRef?.deleteSelected) {
          dockviewContainerRef.deleteSelected();
        }
        selectedNode = null;
        selectedAnnotation = null;
        break;

      // Create menu
      case 'addNode':
        nodePanelFixedPosition = null;
        activeLibrary = 'core';
        mousePosition = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
        break;
      case 'addText':
        activeTool = 'text';
        break;
      case 'addImage':
        activeTool = 'image';
        break;
      case 'addGroup':
        activeTool = 'group';
        break;
      case 'addLine':
        activeTool = 'line';
        break;
      case 'addPolyline':
        activeTool = 'polyline';
        break;

      // View menu
      case 'cleanUpLayout':
        cleanUpLayout();
        break;
      case 'centerOnNodes':
        if (dockviewContainerRef?.centerOnNodes) {
          dockviewContainerRef.centerOnNodes();
        }
        break;
      case 'resetLayout':
        if (frozenStudio()) break;
        // A reset rebuilds the dock, so leave Editor mode's hidden groups first.
        setMode('studio');
        dockviewStore.exitEditorMode();
        dockviewStore.resetLayout();
        break;
      case 'toggleEditorMode':
        if (frozenStudio()) void handOverSession();
        else setMode(mode === 'editor' ? 'studio' : 'editor');
        break;
      case 'gallery':
        setGallery(true);
        break;
      case 'backToEditor':
        void handOverSession();
        break;
      case 'presentationMode':
        togglePresentationMode();
        break;
      case 'maximizeTab':
        dockviewStore.toggleMaximizeActivePanel();
        break;
      // A Focus command opens the panel if it is not there. Focusing alone did
      // nothing for a panel missing from a saved layout, which made
      // View > Focus Agent inert for exactly the people who needed it.
      case 'focusGraph':
        dockviewStore.focusOrOpenPanel('graph-main', 'graph', 'Graph');
        break;
      case 'focusViewer':
        dockviewStore.focusOrOpenPanel('viewer-main', 'viewer', 'Viewer', 'graph-main');
        break;
      case 'focusInspector':
        dockviewStore.focusOrOpenPanel('inspector-main', 'inspector', 'Parameters', 'viewer-main');
        break;
      case 'focusLog':
        dockviewStore.focusOrOpenPanel('log-main', 'log', 'Log', 'viewer-main');
        break;
      case 'focusDefinition':
        dockviewStore.focusOrOpenPanel('definition-main', 'definition', 'Definition', 'inspector-main');
        break;
      case 'focusAgent':
        dockviewStore.focusOrOpenPanel('agent-main', 'agent', 'Agent', 'log-main');
        break;
      case 'focusTimeline':
        dockviewStore.focusOrOpenPanel('timeline-main', 'timeline', 'Timeline', 'graph-main', 'below');
        break;
    }
  }

  async function prepareGraphCandidate(json: any): Promise<Graph> {
    const candidate = GraphEditorAdapter.fromJSON(json).getGraph();
    try {
      await candidate.waitForAnnotationPorts();

      for (const node of candidate.nodes) {
        if (!node.code) continue;
        try {
          const wrappedCode = `return (async function(node, graph) {\n${node.code}\n})(node, graph);`;
          const nodeFunction = new Function('node', 'graph', wrappedCode) as (node: any, graph: any) => Promise<any>;
          node.setFunction(nodeFunction);
        } catch (error) {
          console.warn(`Failed to set function for node ${node.id}:`, error);
        }
      }
    } catch (error) {
      destroyGraph(candidate);
      throw error;
    }

    return candidate;
  }

  function destroyGraph(target: Graph): void {
    target.nodes.forEach(node => {
      try {
        node.onDestroy?.();
      } catch (error) {
        console.warn(`Failed to dispose node ${node.id}:`, error);
      }
    });
    target.closeTextures();
  }

  async function replaceGraph(candidate: Graph, resetHistory = false): Promise<void> {
    const previous = graph, picked = selectedNode;
    graph = candidate;
    graphReplaced(previous, candidate, resetHistory || !previous);
    // The selection follows its id into the new graph; the old node is about to be destroyed.
    selectedNode = picked ? candidate.getNode(picked.id) ?? null : null;

    try {
      studioGraph.restoreConnections();
      await tick();
    } catch (error) {
      graph = previous;
      selectedNode = picked;
      destroyGraph(candidate);
      throw error;
    }

    if (resetHistory) clearHistory();
    if (previous) destroyGraph(previous);
  }

  async function handleNewProject() {
    if (graph && confirm('Create a new project? Unsaved changes will be lost.')) {
      // User confirmed, proceed with new project
    } else if (!graph) {
      // No existing graph, just create new one
    } else {
      // User cancelled
      return;
    }

    // Load default graph from file
    try {
      const response = await fetch('/graphs/default.cascade');
      if (!response.ok) {
        throw new Error('Failed to load default graph');
      }
      const json = await response.json();
      const candidate = await prepareGraphCandidate(json);
      await replaceGraph(candidate, true);
      setDocument('Untitled', null, null);

      // Cook the graph in dependency order. Two reasons this is no longer a
      // parallel map: `n.code` is empty for project-source nodes (their module is
      // fetched compiled from the server, so the filter skipped every one of them
      // and the graph never cooked at all), and running them all at once executes
      // each node before its inputs exist, so everything downstream of a source
      // bails out on the first pass. graph.execute() walks the topological order
      // the engine already computes.
      cookGraph().catch(err => console.warn('Graph execution failed:', err));

      setTimeout(() => {
        if (dockviewContainerRef && dockviewContainerRef.centerOnNodes) {
          dockviewContainerRef.centerOnNodes();
        }
      }, 100);
    } catch (error) {
      console.error('Failed to load default graph:', error);
      if (!graph) {
        graph = GraphEditorAdapter.create().getGraph();
        setDocument('Untitled', null, null);
      }
    }
  }

  /**
   * Load one of the server's graphs, the way startup loads the default.
   *
   * Deliberately the same path `loadProjectGraph` uses rather than a second
   * one: it sets `projectGraphFile`, which is what makes Save write back to
   * the project file instead of offering a download, and what makes Version
   * History work. Opening a project graph through the local-file path would
   * have silently demoted it to a detached document.
   */
  async function handleOpenProjectGraph(filename: string) {
    openGraphOpen = false;
    try {
      const { json, revision } = await readProjectGraph(filename);
      const candidate = await prepareGraphCandidate(json);
      await replaceGraph(candidate, true);
      setDocument(removeExtension(filename), filename, new ProjectGraphDocument(filename, revision));
      await cookGraph().catch(err => console.warn('Graph execution failed:', err));
      setTimeout(() => dockviewContainerRef?.centerOnNodes?.(), 100);
    } catch (error) {
      alert(`Failed to open ${filename}: ` + (error as Error).message);
    }
  }

  async function handleOpenProject() {
    try {
      const file = await triggerFileInput('.cascade');
      if (!file) return;

      const json = await loadGraphFromFile(file);
      const candidate = await prepareGraphCandidate(json);
      await replaceGraph(candidate, true);
      setDocument(removeExtension(file.name), file.name, null);
      // The common way to hit this: opening one project's graph in another
      // project's Studio.
      await checkProjectMismatch(json);

        // Cook the graph in dependency order. Two reasons this is no longer a
        // parallel map: `n.code` is empty for project-source nodes (their module is
        // fetched compiled from the server, so the filter skipped every one of them
        // and the graph never cooked at all), and running them all at once executes
        // each node before its inputs exist, so everything downstream of a source
        // bails out on the first pass. graph.execute() walks the topological order
        // the engine already computes.
      await cookGraph().catch(err => console.warn('Graph execution failed:', err));

      setTimeout(() => {
        if (dockviewContainerRef && dockviewContainerRef.centerOnNodes) {
          dockviewContainerRef.centerOnNodes();
        }
      }, 100);
    } catch (error) {
      alert('Failed to open project: ' + (error as Error).message);
    }
  }

  /** Returns whether the graph was saved. */
  async function handleSave(): Promise<boolean> {
    if (!graph) return false;
    if (!currentFilePath) return handleSaveAs();
    if (projectDocument) return saveProjectDocument(projectDocument);
    if (!await saveGraphWithPicker(graph, currentFilePath)) return false;
    markSaved();
    updateWindowTitle();
    return true;
  }

  /**
   * Served by the `cascade` CLI: write back to the project file itself rather
   * than through a download picker. The server commits the file on every save,
   * which is what File > Version History reads.
   *
   * The unsaved flag is cleared as the graph is sent, not when the answer
   * comes: an edit made in between sets it again and must keep it.
   */
  async function saveProjectDocument(document: ProjectGraphDocument): Promise<boolean> {
    const undecided = () => saveConflict?.document === document && !saveConflict.settled;
    if (undecided()) return false;
    const isOpen = () => projectDocument === document;
    try {
      const result = await document.save(() => {
        if (!graph || !isOpen()) return null;
        const body = serializeGraph(graph);
        markSaved(body);
        return body;
      });
      if (result.status === 'saved') {
        // Said once, not on every save: a broken git repository stays broken.
        if (result.warning && result.warning !== saveWarning) alert(saveWarning = result.warning);
        return true;
      }
      if (result.status === 'conflict' && isOpen()) {
        hasUnsavedChanges = true;
        SaveConflictDialog ??= (await import('./editor/SaveConflictDialog.svelte')).default;
        if (isOpen() && !undecided()) saveConflict = { document, deleted: !result.theirs, settled: false };
      }
    } catch (error) {
      if (isOpen()) hasUnsavedChanges = true;
      alert(`Failed to save ${document.file}: ${(error as Error).message}`);
    }
    return false;
  }

  let saveWarning = '';
  /** The refused save the dialog asks about; `settled` once a choice went through. */
  let saveConflict: { document: ProjectGraphDocument; deleted: boolean; settled: boolean } | null = null;

  async function resolveSaveConflict(conflict: NonNullable<typeof saveConflict>, choice: 'theirs' | 'copy', copyName: string): Promise<{ copy: string; problem?: string }> {
    const { document } = conflict;
    const { saveProjectGraphCopy, takeTheirs } = await import('./editor/saveConflict');
    const serialize = () => graph && projectDocument === document ? serializeGraph(graph) : null;
    if (choice === 'theirs') {
      // History goes too: undoing into my version would save it over theirs.
      const outcome = await takeTheirs(document.file, copyName, serialize, (theirs, unchanged) => loadFromDisk(document, theirs, unchanged, true));
      conflict.settled = !outcome.problem;
      if (conflict.settled) void cookGraph().catch(err => console.warn('Graph execution failed:', err));
      return outcome;
    }
    const body = serialize();
    if (body === null) throw new Error('Another graph is open now.');
    markSaved(body); // as in a save: an edit from here on sets it again
    try {
      const { file, revision } = await saveProjectGraphCopy(copyName, body);
      if (projectDocument !== document) return { copy: file, problem: 'Another graph is open now.' };
      setDocument(removeExtension(file), file, new ProjectGraphDocument(file, revision), isEdited());
      conflict.settled = true;
      return { copy: file };
    } catch (error) {
      if (projectDocument === document) hasUnsavedChanges = true;
      throw error;
    }
  }

  /**
   * Scenes: published parameter values saved from an exported editor, or for
   * one. Opening applies them to this graph as an ordinary unsaved edit.
   */
  async function applySceneToGraph(input: unknown) {
    if (!graph) return;
    const document = JSON.parse(serializeGraph(graph));
    if (!document.editor) throw new Error('This graph declares no editor, so it has no published parameters for a scene to set.');
    const { applySceneInStudio } = await import('./editor/studioScenes');
    const { document: next, warnings } = await applySceneInStudio(document, input);
    const candidate = await prepareGraphCandidate(next);
    await replaceGraph(candidate, false);
    hasUnsavedChanges = true;
    updateWindowTitle();
    await cookGraph().catch(err => console.warn('Graph execution failed:', err));
    if (warnings.length) alert(`Scene opened with notes:\n\n${warnings.join('\n')}`);
  }

  async function sceneOfGraph(name: string) {
    const document = JSON.parse(serializeGraph(graph!));
    if (!document.editor) throw new Error('This graph declares no editor. Publish parameters first (cascade publish, doc/EDITOR_EXPORT.md).');
    const { sceneFromStudio } = await import('./editor/studioScenes');
    return sceneFromStudio(document, name);
  }
  // Saved versions (`editor.storage`) go through the same scene path as scene files.
  setEditorSceneHost({ scene: () => sceneOfGraph(documentName || 'scene'), apply: applySceneToGraph });

  async function handleOpenScene() {
    if (!graph) return;
    try {
      const file = await triggerFileInput('.json');
      if (!file) return;
      await applySceneToGraph(JSON.parse(await file.text()));
    } catch (error) {
      alert('Failed to open scene: ' + (error as Error).message);
    }
  }

  async function handleSaveScene() {
    if (!graph) return;
    try {
      const name = prompt('Scene name', documentName || 'scene')?.trim();
      if (!name) return;
      const scene = await sceneOfGraph(name);
      const blob = new Blob([JSON.stringify(scene, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = window.document.createElement('a');
      link.href = url;
      link.download = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'scene'}.scene.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (error) {
      alert('Failed to save scene: ' + (error as Error).message);
    }
  }

  async function handleSaveAs(): Promise<boolean> {
    if (!graph) return false;

    const suggestedName = documentName === 'Untitled' ? 'my-project.cascade' : `${documentName}.cascade`;
    const savedFilename = await saveGraphWithPicker(graph, suggestedName);
    if (!savedFilename) return false;

    setDocument(savedFilename.replace(/\.cascade$/, ''), savedFilename, null);
    return true;
  }

  function handleDuplicate() {
    if (!graph) return;
    
    // Create a copy of the current graph
    const json = graph.toJSON();
    const adapter = GraphEditorAdapter.fromJSON(json);
    const newGraph = adapter.getGraph();
    
    // Offset all nodes slightly
    newGraph.nodes.forEach(node => {
      node.position.x += 50;
      node.position.y += 50;
    });
    
    const original = graph, unsaved = isEdited();
    graph = newGraph;
    void tick().then(() => original.closeTextures());
    setDocument(documentName + ' Copy', null, null, unsaved);
    
    // Execute all nodes to initialize them
    newGraph.nodes.forEach(node => {
      if (node.code) {
        try {
          const nodeFunction = new Function('node', 'graph', node.code);
          node.setFunction(nodeFunction);
        } catch (err) {
          console.warn('Failed to execute node ' + node.id + ':', err);
        }
      }
    });
    void cookGraph().catch(err => console.warn('Failed to initialize duplicated graph:', err));
    
    // Center canvas on nodes after duplicating
    setTimeout(() => {
      if (dockviewContainerRef && dockviewContainerRef.centerOnNodes) {
        dockviewContainerRef.centerOnNodes();
      }
    }, 100);
  }

  function updateWindowTitle() {
    if (typeof document !== 'undefined') {
      const dirtyIndicator = hasUnsavedChanges || $canvasEdit ? ' *' : '';

      /**
       * The project's name comes first, because that is what a tab is being
       * scanned for — a row of tabs all reading "Cascade - …" is a row you
       * have to read to the end of. The app's name still follows, so the tab
       * says what it is.
       *
       * The graph's own `metadata.name` wins when it has one; otherwise the
       * file name, which is what an unnamed graph is actually known by.
       */
      const projectName =
        graph?.project?.name && graph.project.name !== 'Cascade Graph'
          ? graph.project.name
          : projectManifestName
            ? projectManifestName
          : documentName && documentName !== 'Untitled'
            ? documentName
            : 'Untitled';
      document.title = `${projectName}${dirtyIndicator} - Cascade`;
    }
  }

  /**
   * Restore graph from a history snapshot (for undo/redo)
   */
  async function restoreFromSnapshot(snapshot: GraphSnapshot) {
    if (!graph) return;
    // Before the first await: the file watcher reloads a document with no
    // unsaved changes, and would put the saved file back over the undo.
    hasUnsavedChanges = true;
    updateWindowTitle();
    const candidate = await prepareGraphCandidate(snapshot.json);
    await replaceGraph(candidate);

    // Restore selection
    selectedNode = snapshot.selectedNodeId ? graph.getNode(snapshot.selectedNodeId) : null;
    selectedAnnotation = snapshot.selectedAnnotationId;

    // Cook the graph in dependency order. Two reasons this is no longer a
    // parallel map: `n.code` is empty for project-source nodes (their module is
    // fetched compiled from the server, so the filter skipped every one of them
    // and the graph never cooked at all), and running them all at once executes
    // each node before its inputs exist, so everything downstream of a source
    // bails out on the first pass. graph.execute() walks the topological order
    // the engine already computes.
    cookGraph().catch(err => console.warn('Graph execution failed:', err));
  }

  async function stepHistory(pop: typeof popUndo) {
    const snapshot = graph && pop(graph, selectedNode?.id || null, selectedAnnotation);
    if (!snapshot) return;
    await restoreFromSnapshot(snapshot);
  }
  const handleUndo = () => stepHistory(popUndo);
  const handleRedo = () => stepHistory(popRedo);

  /**
   * Record current state to history (called before edits)
   */
  function recordHistory() {
    if (!graph) return;
    recordSnapshotImmediate(graph, selectedNode?.id || null, selectedAnnotation);
    hasUnsavedChanges = true;
    updateWindowTitle();
  }

  // Update window title when document name changes
  $: if (documentName) {
    updateWindowTitle();
  }

  // Update window title when unsaved changes state changes
  $: hasUnsavedChanges, $canvasEdit, updateWindowTitle();

  /**
   * Cook the whole graph, repeatedly, until it stops producing anything new.
   *
   * A single pass is not enough, and the reason is structural: a node's PORTS
   * are created by running its code, so before a node has ever executed it has
   * no output ports — which means the engine's dependency walk can't see past
   * it, and every node looks like an entry point with no inputs. One pass
   * therefore only ever advances the graph by a level or so, and the stages
   * downstream bail out on missing inputs.
   *
   * Repeating until the number of resolved outputs stops growing settles it.
   * That is affordable only because the stages cache their results — a repeat
   * pass over already-computed nodes costs close to nothing.
   */
  async function cookGraph(maxPasses = 16): Promise<void> {
    if (!graph) return;
    let previous = -1;
    let previousPending = -1;
    for (let pass = 0; pass < maxPasses; pass++) {
      await graph.execute();
      // Ports that appeared during this pass may let more connections bind.
      studioGraph.restoreConnections();

      // The Studio controller publishes any ports and wires created this pass.
      await tick();

      const resolved = graph.nodes.reduce(
        (total: number, node: any) =>
          total + node.outputs.filter((port: any) => port.value !== undefined && port.value !== null).length,
        0
      );
      const pending = ((graph as any)._connectionsToRestore ?? []).length;
      // Settled only when NEITHER measure moved. Watching the resolved count
      // alone stopped a pass too early: a node can become runnable on the very
      // pass that bound its last connection, and that pass adds a connection
      // without yet adding an output.
      if (resolved === previous && pending === previousPending) {
        // Nothing moved because modules are still on their way: their ports bind next.
        if (await graph.modulesArrived()) {
          studioGraph.restoreConnections();
          continue;
        }
        /**
         * The warm-up is over, so an edge that has not bound is unbindable
         * rather than pending. Until this is said, the scheduler holds back
         * every node such an edge targets — which is right during the passes
         * above and wrong afterwards, where it would mean the node never cooks
         * at all.
         */
        graph.markConnectionsSettled();
        console.log(`[Cook] settled after ${pass + 1} passes: ${resolved} outputs` +
          (pending ? `, ${pending} connections unresolved (bypassed or unrunnable upstream)` : ''));
        if (pending) {
          console.log('[Cook] unresolved:', ((graph as any)._connectionsToRestore ?? [])
            .map((c: any) => `${c[0][0]}.${c[0][2] ?? c[0][1]}->${c[1][0]}.${c[1][2] ?? c[1][1]}`).join(' '));
        }
        return;
      }
      previous = resolved;
      previousPending = pending;
    }
    console.warn(`[Cook] still changing after ${maxPasses} passes — stopping`);
  }

  /**
   * Ask the `cascade` server which graph this project opens with, and fetch it.
   * Returns null when the app isn't served by the CLI or when the project has
   * no unambiguous default; startup then falls through to the bundled graph.
   */
  async function loadProjectGraph(): Promise<({ filename: string } & ProjectGraph) | null> {
    try {
      const listing = await fetch('/api/graph');
      if (!listing.ok) return null;
      const { default: defaultFile, graphs } = await listing.json();
      // `?graph=<file>` is a deep link (`cascade open`, Cairn's "Open in
      // Cascade"): it wins over the project default when the file is one the
      // server lists, and is ignored otherwise.
      const requested = new URLSearchParams(window.location.search).get('graph');
      const listed = Array.isArray(graphs) ? graphs.map((g: unknown) => typeof g === 'string' ? g : (g as { file?: string })?.file) : [];
      // `?derivative=<id>` opens a brand derivative as its own variation: its
      // graph, its nodes/ first (src/engine/derivativeScope.ts), its parent linked.
      const derivativeId = currentDerivative() ?? frozenStudio()?.derivative?.id ?? null;
      if (derivativeId) {
        const badge = await import('./editor/DerivativeBadge.svelte');
        DerivativeBadge = badge.default;
        derivative = await badge.lookupDerivative(derivativeId);
      }
      const filename = requested && listed.includes(requested) ? requested : (derivative?.graph ?? defaultFile);
      if (!filename) return null;

      return { filename, ...await readProjectGraph(filename) };
    } catch (err) {
      console.warn('[Startup] No project graph available from the server:', err);
      return null;
    }
  }

  /**
   * Cross-origin switch (plan v3 step 6, src/editor/sessionHandover.ts). A frozen
   * export shows the Studio | Editor switch only once its configured Studio answers
   * the probe; in a Studio opened from one, "Editor" hands back to the page it came from.
   * Loaded on demand: a served Studio that hands nothing over never fetches it.
   */
  const handover = () => import('./editor/sessionSwitch');
  let studioLink: string | null = null;
  let studioReachable = !frozenStudio();
  let returnTo: string | null = sessionStorage.getItem('cascade.session.returnTo');
  const studioLinkReady = frozenStudioReady.then(async (manifest) => {
    if (manifest) studioLink = (await handover()).exportStudioUrl(manifest);
  }).catch(() => {});
  void studioLinkReady.then(async () => {
    if (studioLink) studioReachable = await (await handover()).probeStudio(studioLink);
  });

  async function handOverSession(): Promise<void> {
    const manifest = frozenStudio();
    const file = manifest ? manifest.graph.file : projectGraphFile;
    const to = manifest ? studioLink && { studio: studioLink } : returnTo && { back: returnTo };
    if (graph && file && to) await (await handover()).leaveWithSession(JSON.parse(serializeGraph(graph)), file, to);
  }

  async function applyIncomingSession(): Promise<void> {
    const id = new URLSearchParams(window.location.search).get('session');
    if (!id || !graph) return;
    await studioLinkReady;
    returnTo = await (await handover()).arriveWithSession(id, frozenStudio() ? studioLink : '', JSON.parse(serializeGraph(graph)), async (next) => {
      await replaceGraph(await prepareGraphCandidate(next), true);
      selectedNode ??= declaredViewNode(); // the picture they were looking at
      hasUnsavedChanges = true;
      updateWindowTitle();
      await cookGraph().catch(err => console.warn('Graph execution failed:', err));
    });
  }

  /**
   * `?node=<id>` and `?frame=<n>` (from `cascade open --node --frame`): after
   * the graph has loaded and cooked, seek the timeline, then select the node,
   * centre on it and let the viewer show it. Either one that does not resolve
   * is ignored with a console warning. `lock=` is resolved by `cascade open --lock`
   * into `node=` before the URL is built, so Studio only carries it.
   */
  async function applyDeepLink(): Promise<void> {
    const link = parseDeepLink(window.location.search);
    if (!graph || (link.node === undefined && link.frame === undefined && link.lock === undefined)) return;
    if (link.frame !== undefined) {
      const start = graph.timeline?.start ?? 1;
      const end = graph.timeline?.end ?? 250;
      if (!frameInRange(link.frame, start, end)) {
        console.warn(`[DeepLink] frame ${link.frame} is outside the timeline ${start}-${end}; ignoring`);
      } else {
        setCurrentFrame(link.frame);
        cascade.markTimeDependentDirty();
        await cookGraph().catch(err => console.warn('Graph execution failed:', err));
      }
    }
    if (link.node !== undefined && !dockviewContainerRef?.focusNode?.(link.node)) {
      console.warn(`[DeepLink] no node "${link.node}" in this graph; ignoring`);
    }
  }

  /**
   * Reload the open document because it changed on disk.
   *
   * This is what makes the agent console work the way Marcus asked for — the
   * agent rewrites the `.cascade` file and the graph window catches up, without
   * the whole of Cascade being reloaded mid-scene. It is worth having on its own
   * account too: the same is true of an edit made in an external editor.
   *
   * Two refusals, both deliberate. A document whose content matches what is
   * already in memory is Studio's own save echoing back off the watcher, and
   * reloading on it would drop the selection and re-cook for nothing. And
   * unsaved changes are never discarded by the app deciding for itself — it says
   * so and leaves the document alone, which is the same rule the build watcher
   * follows.
   */
  let reloading = false;
  let reloadWanted = false;

  async function reloadDocumentFromDisk(): Promise<void> {
    reloadWanted = true;
    if (reloading) return;
    reloading = true;
    try {
      // Again when it changed during the reload: agents write several edits in a row.
      while (reloadWanted) {
        reloadWanted = false;
        await reloadOnce();
      }
    } catch (error) {
      console.warn('[graph watch] reload failed:', error);
    } finally {
      reloading = false;
    }
  }

  async function reloadOnce(): Promise<void> {
    const document = projectDocument;
    const theirs = await document?.readChange();
    if (!document || !theirs || !graph || projectDocument !== document) return;
    if (documentFingerprint(theirs.json) === documentFingerprint(JSON.parse(serializeGraph(graph)))) {
      document.revision = theirs.revision;
      return;
    }
    if (isEdited()) {
      console.warn(`[graph watch] ${document.file} changed on disk; not reloading over unsaved changes.`);
      return;
    }
    const open = graph;
    if (!await loadFromDisk(document, theirs, () => projectDocument === document && graph === open && !isEdited() && !document.saving)) return;
    await cookGraph().catch(err => console.warn('Graph execution failed:', err));
    console.log(`[graph watch] reloaded ${document.file} from disk`);
  }

  /**
   * Replace the open graph with what is on disk, unless `mayReplace` says no
   * once it is ready: preparing takes time, and an edit or a save can start in it.
   */
  async function loadFromDisk(document: ProjectGraphDocument, theirs: ProjectGraph, mayReplace: () => boolean, resetHistory = false): Promise<boolean> {
    const candidate = await prepareGraphCandidate(theirs.json);
    if (!mayReplace()) {
      destroyGraph(candidate);
      return false;
    }
    const before = { revision: document.revision, unsaved: isEdited() };
    const replaced = replaceGraph(candidate, resetHistory);
    // The graph is swapped by now, so its revision and flag change in the same step.
    document.revision = theirs.revision;
    markSaved();
    try {
      await replaced;
    } catch (error) {
      document.revision = before.revision;
      hasUnsavedChanges = before.unsaved;
      throw error;
    }
    await checkProjectMismatch(theirs.json);
    return true;
  }

  /**
   * Warn when a graph has been opened in the wrong server.
   *
   * A Cascade server serves one project root, so another project's `project.*`
   * nodes cannot be compiled here and each one fails on its own — which reads
   * as a graph full of broken nodes rather than as the single fact that it is
   * in the wrong Studio. Asking the server what it has, and comparing, states
   * the cause once.
   */
  async function checkProjectMismatch(document: unknown): Promise<void> {
    projectMismatch = null;
    try {
      const [{ launchHint, missingProjectModules }, nodesResponse, graphResponse] = await Promise.all([
        import('./editor/projectMismatch'), // rarely has something to say: not on first paint
        fetch(withDerivative('/api/nodes')),
        fetch('/api/graph'),
      ]);
      if (!nodesResponse.ok) return;
      const available: string[] = (await nodesResponse.json())?.modules ?? [];
      const missing = missingProjectModules(document, available);
      if (!missing.length) return;
      const root = graphResponse.ok ? ((await graphResponse.json())?.root ?? '') : '';
      projectMismatch = { missing, root, hint: launchHint('') };
    } catch {
      // No server, or one too old to have /api/nodes. Nothing the reader can
      // act on, so stay quiet rather than guess.
    }
  }

  /**
   * Load a past version into the editor. Deliberately NOT a git operation:
   * the old graph becomes the current unsaved document, so nothing on disk
   * changes until Marcus saves, and saving it writes the next version on top
   * rather than rewriting anything. Reverting a revert is just another restore.
   */
  async function handleRestoreVersion(event: CustomEvent<{ json: any; version: { shortSha: string } }>) {
    const { json, version } = event.detail;
    const candidate = await prepareGraphCandidate(json);
    await replaceGraph(candidate, true);
    versionHistoryOpen = false;
    // Still the same project file — saving writes the restored graph forward.
    hasUnsavedChanges = true;
    updateWindowTitle();

    // Cook the graph in dependency order. Two reasons this is no longer a
    // parallel map: `n.code` is empty for project-source nodes (their module is
    // fetched compiled from the server, so the filter skipped every one of them
    // and the graph never cooked at all), and running them all at once executes
    // each node before its inputs exist, so everything downstream of a source
    // bails out on the first pass. graph.execute() walks the topological order
    // the engine already computes.
    cookGraph().catch(err => console.warn('Graph execution failed:', err));

    console.log(`[Version] Restored ${projectGraphFile} at ${version.shortSha} — unsaved until you save`);
  }

  /**
   * Re-lay the graph top to bottom. Cascade puts a node's inputs on its top edge
   * and its outputs on the bottom, so a downward flow means every wire leaves a
   * bottom and arrives at a top — no wire has to double back, and far fewer
   * cross.
   */
  async function cleanUpLayout() {
    if (!graph) return;
    // Loaded on use: layout is not part of first paint.
    // The same code as `cascade graph layout`; Studio only measures instead of estimating.
    const [{ edgesFromConnections }, { layoutLevels }] = await Promise.all([
      import('../packages/runtime/src/layout/topDown.js'),
      import('../packages/runtime/src/layout/levels.js'),
    ]);
    const activeGraph = graph;
    recordHistory();
    // Measure what is actually on screen: node widths vary with port count and
    // a variadic list, and spacing by a fixed pitch overlapped the wide ones.
    // The WHOLE node: control box plus the name label beside it. Measuring only
    // the box packed columns to the box width, so long names ran straight over
    // the next node and became unreadable — which is the width that matters,
    // since the name is what you navigate by.
    const sizes = new Map<string, { width: number; height: number }>();
    document.querySelectorAll<HTMLElement>('.node[data-node-id], .annotation[data-annotation-id]').forEach((el) => {
      const id = el.dataset.nodeId ?? el.dataset.annotationId;
      if (!id) return;
      // offsetWidth, not getBoundingClientRect: the canvas is CSS-transformed,
      // so a bounding rect is in SCREEN pixels and depends on the current zoom,
      // while positions are in graph pixels. Dividing by a zoom read from the
      // wrong place is how the widths came out too small and the nodes packed
      // on top of each other. offsetWidth is the untransformed layout width.
      //
      // The whole node element — box plus label — because that is the footprint
      // that must not collide, and the label is what you read.
      sizes.set(id, {
        width: Math.max(el.offsetWidth, 90),
        height: Math.max(el.offsetHeight, 50),
      });
    });

    const annotationIds = new Set(activeGraph.annotations.map(annotation => annotation.id));
    const result = layoutLevels(activeGraph.elements.map(element => {
      const annotation = activeGraph.getAnnotation(element.id);
      const measured = sizes.get(element.id);
      return {
        id: element.id,
        parent: element.parent?.id ?? null,
        width: measured?.width ?? annotation?.size?.width ?? 240,
        height: measured?.height ?? annotation?.size?.height ?? 104,
        annotation: annotationIds.has(element.id),
        ...(annotation?.type === 'Group' ? { members: [...(annotation.containedElements ?? [])] } : {}),
      };
    }), edgesFromConnections(activeGraph.connections));
    for (const [id, next] of result.positions) {
      const element = activeGraph.getElement(id) as any;
      if (!element) continue;
      const dx = next.x - element.position.x;
      const dy = next.y - element.position.y;
      element.position = next;
      if (element.endPosition) element.endPosition = { x: element.endPosition.x + dx, y: element.endPosition.y + dy };
      if (element.points) element.points = element.points.map((point: { x: number; y: number }) => ({ x: point.x + dx, y: point.y + dy }));
    }
    for (const [id, size] of result.groupSizes) {
      const group = activeGraph.getAnnotation(id);
      if (group) group.size = size;
    }
    graph.elements = [...graph.elements];
    bumpGraphStructure();

    /**
     * Then again after the DOM has caught up.
     *
     * Wire geometry is measured from where the port dots actually are on
     * screen, so the first recompute reads the positions the nodes had a moment
     * ago — the nodes jump and the wires stay behind, until a pan happens to
     * recompute them. One tick, then ask again.
     */
    hasUnsavedChanges = true;
    updateWindowTitle();

    /**
     * Then again once the browser has actually laid the nodes out.
     *
     * Wire geometry is measured from where the port dots are on screen, and a
     * Svelte tick is not enough: the SVG renders in the same flush as the nodes
     * move, so it reads positions one frame stale. Measured — 78 of 131 wires
     * shifted, some by 350px, the moment you panned and forced a recompute.
     * Two animation frames puts the measurement after real layout.
     */
    requestAnimationFrame(() => requestAnimationFrame(() => {
      bumpGraphStructure();
      dockviewContainerRef?.centerOnNodes?.();
      // Centring moves the canvas transform the measurements are relative to,
      // so ask once more after that has settled too.
      requestAnimationFrame(() => requestAnimationFrame(() => bumpGraphStructure()));
    }));
  }

  // Set initial window title
  onMount(() => {
    // Wire up Node's prop params change callback to editor's store
    Node.onPropParamsChanged = incrementPropUpdateCounter;

    updateWindowTitle();

    // Which node modules run server-side vs in the page — drives the badge on
    // each node. Fire and forget: no badge is a fine outcome if it fails.
    loadExecutionLocus();

    // Node sources changing on disk restale the nodes using them, so an edit
    // in an external editor shows up on the next cook instead of needing the
    // whole app reloaded.
    const unsubNodeSources = watchNodeSources({ getTarget: () => graph ?? null });

    // Say so rather than reload: an unsaved graph must not be thrown away by
    // the app deciding for itself.
    // The document changing on disk — an agent prompt, or an external editor —
    // reloads just the graph rather than the whole app.
    const unsubGraphDocument = watchGraphDocument({
      getFile: () => projectGraphFile,
      onChanged: reloadDocumentFromDisk,
    });

    // What the agent console needs to know before it hands a prompt over: which
    // file the agent would be editing, whether Studio is still holding changes
    // the agent's rewrite would silently destroy, and how to save them first.
    const unsubDocumentBridge = registerStudioDocumentBridge({
      file: () => projectGraphFile,
      // A save under way can still be refused, so it does not count as clean yet.
      isDirty: () => isEdited() || !!projectDocument?.saving,
      save: handleSave,
    });

    const unsubBuild = watchBuild(() => { buildIsStale = true; });

    // Subscribe to settings dialog requests from nodes/components
    const unsubSettingsRequest = settingsDialogRequest.subscribe(requested => {
      if (requested) {
        loadSettingsDialog().then(() => settingsDialogOpen = true);
        clearSettingsDialogRequest();
      }
    });

    // Load default graph on startup (async IIFE to avoid onMount return type issues)
    (async () => {
    if (!graph) {
      try {
        let json: any;

        // Served by the `cascade` CLI: open the project's own graph. The
        // server resolves which one — the file named on the command line
        // (`cascade artwork.cascade`), else `index.cascade`, else the
        // sole `.cascade` file in the directory `cascade` was launched in.
        const projectGraph = await loadProjectGraph();
        if (projectGraph) {
          console.log('[Startup] Loading project graph from server:', projectGraph.filename);
          json = projectGraph.json;
        }

        // Fall back to default graph
        if (!json) {
          const response = await fetch('/graphs/default.cascade');
          if (!response.ok) {
            throw new Error('Failed to load default graph');
          }
          json = await response.json();
        }

        const candidate = await prepareGraphCandidate(json);
        await replaceGraph(candidate);
        const file = projectGraph?.filename ?? null;
        setDocument(file ?? 'Untitled', file, projectGraph && new ProjectGraphDocument(projectGraph.filename, projectGraph.revision));
        await checkProjectMismatch(json);
        if (projectGraphFile) {
          try {
            const { loadProjectSettings } = await import('./editor/projectSettingsApi');
            const projectState = await loadProjectSettings();
            missingProjectCredentials = projectState.missingCredentials;
            projectManifestName = projectState.manifest.name;
            updateWindowTitle();
          } catch { missingProjectCredentials = []; }
        }

        // Cook in dependency order — see the note on the other call sites: the
        // n.code filter skips every project-source node, and a parallel map runs
        // each node before its inputs exist.
        if (missingProjectCredentials.length === 0) {
          await cookGraph().catch(err => console.warn('Graph execution failed:', err));
        } else {
          console.warn(`[Startup] Cook deferred until required credentials are set: ${missingProjectCredentials.join(', ')}`);
        }

        // Center canvas on nodes after loading
        setTimeout(() => {
          if (dockviewContainerRef && dockviewContainerRef.centerOnNodes) {
            dockviewContainerRef.centerOnNodes();
          }
        }, 100);
        if (projectGraph) setTimeout(() => void applyDeepLink(), 300);
        if (projectGraph) setTimeout(() => void applyIncomingSession(), 350);
      } catch (error) {
        console.error('Failed to load default graph:', error);
        // Fallback: create empty graph
        const adapter = GraphEditorAdapter.create();
        graph = adapter.getGraph();
        setDocument('Untitled', null, null, hasUnsavedChanges);
      }
    }
    isGraphLoading = false;
    })(); // End of async IIFE for graph loading

    // Track global mouse position
    function handleMouseMove(e: MouseEvent) {
      globalMousePosition = { x: e.clientX, y: e.clientY };
    }
    window.addEventListener('mousemove', handleMouseMove);
    
    // Keyboard shortcuts
    function handleKeyDown(e: KeyboardEvent) {
      if (mode === 'editor' && !editorKeyAllowed(e, !!frozenStudio())) return;
    // C — the node colour palette. This key was the cook toggle; cook moved to
    // K, which is free and still has a button on every node. Colour earns the
    // shorter key: it is the grouping you reach for while reading a graph.
    if ((e.key === 'c' || e.key === 'C') && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      const target = e.target as HTMLElement;
      if (target.tagName !== 'INPUT' && target.tagName !== 'TEXTAREA' && !target.isContentEditable) {
        e.preventDefault();
        colorPaletteOpen = !colorPaletteOpen;
        void loadColorPalette();
        return;
      }
    }

      // Presentation mode toggle (⌘. or Ctrl.)
      if ((e.metaKey || e.ctrlKey) && e.key === '.') {
        e.preventDefault();
        togglePresentationMode();
      }

      // ⌘Z - Undo
      if ((e.metaKey || e.ctrlKey) && e.key === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
        return;
      }

      // ⌘Shift+Z - Redo
      if ((e.metaKey || e.ctrlKey) && e.key === 'z' && e.shiftKey) {
        e.preventDefault();
        handleRedo();
        return;
      }

      // Tool shortcuts
      const toolTarget = e.target as HTMLElement;
      if (toolTarget.tagName !== 'INPUT' && toolTarget.tagName !== 'TEXTAREA') {
        // V - Select tool
        if (e.key === 'v' || e.key === 'V') {
          if (!e.metaKey && !e.ctrlKey) {
            activeTool = 'select';
          }
        }
        
        // H - Center canvas on home position (same as cmd-0)
        if ((e.key === 'h' || e.key === 'H') && !e.metaKey && !e.ctrlKey && !e.altKey) {
          e.preventDefault();
          if (dockviewContainerRef && dockviewContainerRef.centerOnNodes) {
            dockviewContainerRef.centerOnNodes();
          }
        }
        
        // Annotation shortcuts (Alt + key)
        if (e.altKey && !e.metaKey && !e.ctrlKey) {
          if (e.key === 't' || e.key === 'T') {
            e.preventDefault();
            activeTool = 'text';
          }
          if (e.key === 'i' || e.key === 'I') {
            e.preventDefault();
            activeTool = 'image';
          }
          if (e.key === 'g' || e.key === 'G') {
            e.preventDefault();
            activeTool = 'group';
          }
          if (e.key === 'l' || e.key === 'L') {
            e.preventDefault();
            activeTool = 'line';
          }
          if (e.key === 'p' || e.key === 'P') {
            e.preventDefault();
            activeTool = 'polyline';
          }
        }
      }
      
      // Open node panel with Tab
      if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        // Only if not typing in an input field
        const target = e.target as HTMLElement;
        if (target.tagName !== 'INPUT' && target.tagName !== 'TEXTAREA') {
          e.preventDefault();
          if (activeLibrary || activeCategory) {
            activeLibrary = null;
            activeCategory = null;
            nodePanelFixedPosition = null;
          } else {
            // Clear fixed position - use mouse-based positioning
            nodePanelFixedPosition = null;
            // Get graph window element and check if mouse is inside it
            const graphWindow = document.querySelector('[data-window-id="graph"]') as HTMLElement;
            if (graphWindow) {
              const rect = graphWindow.getBoundingClientRect();
              // Check if current mouse position is inside graph window
              if (
                globalMousePosition.x >= rect.left &&
                globalMousePosition.x <= rect.right &&
                globalMousePosition.y >= rect.top &&
                globalMousePosition.y <= rect.bottom
              ) {
                // Mouse is inside graph window - use mouse position
                mousePosition = { ...globalMousePosition };
              } else {
                // Mouse is outside - use center of graph window
                mousePosition = {
                  x: rect.left + rect.width / 2,
                  y: rect.top + rect.height / 2
                };
              }
            } else {
              // No graph window found - use center of screen
              mousePosition = {
                x: window.innerWidth / 2,
                y: window.innerHeight / 2
              };
            }
            // Open with first available library
            activeLibrary = 'core';
          }
        }
      }
      
      // Close node panel with Escape
      if (e.key === 'Escape' && (activeLibrary || activeCategory)) {
        activeLibrary = null;
        activeCategory = null;
        nodePanelFixedPosition = null;
      }
      
      // Additional keyboard shortcuts
      // ⌘B - Maximize/restore active panel
      if ((e.metaKey || e.ctrlKey) && e.key === 'b') {
        e.preventDefault();
        dockviewStore.toggleMaximizeActivePanel();
      }
      
      // ⌘/ - Toggle node panel (same as Tab)
      if ((e.metaKey || e.ctrlKey) && e.key === '/') {
        e.preventDefault();
        const target = e.target as HTMLElement;
        if (target.tagName !== 'INPUT' && target.tagName !== 'TEXTAREA') {
          if (activeLibrary || activeCategory) {
            activeLibrary = null;
            activeCategory = null;
            nodePanelFixedPosition = null;
          } else {
            nodePanelFixedPosition = null;
            mousePosition = {
              x: window.innerWidth / 2,
              y: window.innerHeight / 2
            };
            activeLibrary = 'core';
          }
        }
      }
      
      // ⌘; - Toggle inspector
      if ((e.metaKey || e.ctrlKey) && e.key === ';') {
        e.preventDefault();
        if (selectedNode) {
          selectedNode = null;
        } else if (selectedNode === null) {
          // Would need to get last selected node, but for now just close
          selectedNode = null;
        }
      }

      // ⌘, - Settings
      if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault();
        loadSettingsDialog().then(() => settingsDialogOpen = true);
      }

      // File shortcuts use Alt to avoid conflicting with browser shortcuts.
      const fileModifier = e.altKey;

      // Alt+N - New project
      if (fileModifier && e.key === 'n' && !e.shiftKey) {
        e.preventDefault();
        handleNewProject();
      }

      // Alt+O - Open project
      if (fileModifier && e.key === 'o' && !e.shiftKey) {
        e.preventDefault();
        handleOpenProject();
      }

      // Alt+S - Save project
      if (fileModifier && e.key === 's') {
        e.preventDefault();
        if (e.shiftKey) {
          handleSaveAs();
        } else {
          handleSave();
        }
      }

      // ⌘D - Duplicate (when not in input)
      if ((e.metaKey || e.ctrlKey) && e.key === 'd') {
        const target = e.target as HTMLElement;
        if (target.tagName !== 'INPUT' && target.tagName !== 'TEXTAREA') {
          e.preventDefault();
          handleDuplicate();
        }
      }
      
      // Behavior Toggle Shortcuts (v1.2)
      const behaviorTarget = e.target as HTMLElement;
      if (behaviorTarget.tagName !== 'INPUT' && behaviorTarget.tagName !== 'TEXTAREA' && graph && selectedNode) {
        // B (bypass) is the Canvas's: handled here as well, one press toggled it twice.

        // K - Toggle cook (was C)
        if (e.key === 'k' || e.key === 'K') {
          if (!e.metaKey && !e.ctrlKey) {
            e.preventDefault();
            if (e.shiftKey) {
              // Shift+K - Multi-cook (cook this chain)
              selectedNode.setCook(true);
              // Cook all downstream nodes
              const cookDownstream = (node: Node) => {
                node.outputs.forEach((output) => {
                  output.connections.forEach((conn) => {
                    const downstreamNode = graph?.getNode(conn.to.nodeId);
                    if (downstreamNode) {
                      downstreamNode.setCook(true);
                      cookDownstream(downstreamNode);
                    }
                  });
                });
              };
              cookDownstream(selectedNode);
            } else {
              // Normal K: Always clear other cooking nodes first, then toggle this one
              if (selectedNode.cook) {
                selectedNode.setCook(false);
              } else {
                graph.clearCookingNodes();
                selectedNode.setCook(true);
              }
            }
          }
        }
        
        // Alt+B - Clear all bypasses
        if (e.altKey && (e.key === 'b' || e.key === 'B')) {
          e.preventDefault();
          graph.nodes.forEach(node => {
            if (node.bypass) {
              node.setBypass(false);
            }
          });
        }
        
        // Alt+K - Clear all cooking
        if (e.altKey && (e.key === 'k' || e.key === 'K')) {
          e.preventDefault();
          graph.clearCookingNodes();
        }
      }
      
      // Delete - Delete selected node
      if (e.key === 'Delete' && graph && selectedNode) {
        const target = e.target as HTMLElement;
        if (target.tagName !== 'INPUT' && target.tagName !== 'TEXTAREA') {
          e.preventDefault();
          recordHistory();
          graph.removeNode(selectedNode.id);
          selectedNode = null;
        }
      }
      
      // Alt+H - Home (reset view)
      if (e.altKey && (e.key === 'h' || e.key === 'H')) {
        const target = e.target as HTMLElement;
        if (target.tagName !== 'INPUT' && target.tagName !== 'TEXTAREA') {
          e.preventDefault();
          if (dockviewContainerRef && dockviewContainerRef.centerOnNodes) {
            dockviewContainerRef.centerOnNodes();
          }
        }
      }

      // Panel focus shortcuts (Ctrl+1-7)
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
        const focusTargets: Record<string, () => void> = {
          '1': () => handleMenuAction('focusGraph'),
          '2': () => handleMenuAction('focusViewer'),
          '3': () => handleMenuAction('focusInspector'),
          '4': () => handleMenuAction('focusLog'),
          '5': () => handleMenuAction('focusAgent'),
          '6': () => handleMenuAction('focusDefinition'),
          '7': () => handleMenuAction('focusTimeline'),
        };
        const focusTarget = focusTargets[e.key];
        if (focusTarget) {
          e.preventDefault();
          focusTarget();
        }
      }

      // Ctrl+W - Close active panel (except graph-main)
      if ((e.ctrlKey || e.metaKey) && e.key === 'w' && !e.shiftKey) {
        const activePanel = dockviewStore.activePanel;
        if (activePanel && activePanel !== 'graph-main') {
          e.preventDefault();
          dockviewStore.removePanel(activePanel);
        }
      }

      // Ctrl+Shift+P - Reset layout
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'P' && !frozenStudio()) {
        e.preventDefault();
        dockviewStore.resetLayout();
      }
    }
    
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('mousemove', handleMouseMove);
      unsubSettingsRequest();
      unsubNodeSources();
      unsubGraphDocument();
      unsubDocumentBridge();
      unsubBuild();
    };
  });
</script>

<div class="app" class:editor-mode={mode === 'editor'} class:presentation-mode={presentationMode}>
  {#if derivative && DerivativeBadge}
    <svelte:component this={DerivativeBadge} {derivative} />
  {/if}
  {#if buildIsStale}
    <div class="build-stale" role="status">
      <span>Cascade updated. This tab is running the previous build.</span>
      <button on:click={() => location.reload()}>Reload</button>
    </div>
  {/if}
  {#if projectMismatch}
    <div class="project-mismatch" role="alert">
      <span>
        This graph needs project nodes this server does not have
        ({projectMismatch.missing.slice(0, 3).map((id) => id.slice('project.'.length)).join(', ')}{projectMismatch.missing.length > 3
          ? `, and ${projectMismatch.missing.length - 3} more`
          : ''}), so they cannot cook here. This server serves
        {projectMismatch.root || 'another project'}. Launch the graph's own project from the CLI:
      </span>
      <code>{projectMismatch.hint}</code>
      <button on:click={() => (projectMismatch = null)}>Dismiss</button>
    </div>
  {/if}
  {#if gallery && GalleryView}
    <svelte:component this={GalleryView} title={graph?.editor?.title ?? displayName} presets={graph?.editor?.presets ?? []}
      parameters={graph?.editor?.parameters ?? []} thumbnails={frozenStudio()?.thumbnails ?? {}} onOpen={() => setGallery(false)} />
  {/if}
  {#if !presentationMode}
    <MenuBar
      documentName={displayName}
      canUndo={$canUndo}
      canRedo={$canRedo}
      editorMode={mode === 'editor'}
      {studioReachable}
      backToEditor={!!returnTo && !frozenStudio()}
      frozen={!!frozenStudio()}
      galleryReachable={!!graph?.editor?.presets?.length}
      on:action={(e) => handleMenuAction(e.detail)}
      on:openNodePanel={(e) => {
        activeLibrary = 'core';
        // Position panel directly below the Create button (dropdown mode)
        nodePanelFixedPosition = { x: e.detail.x, y: e.detail.y };
      }}
      on:nameChange={(e) => {
        documentName = e.detail;
        hasUnsavedChanges = true;
        updateWindowTitle();
      }}
    />
  {/if}
  <DockviewContainer
    bind:this={dockviewContainerRef}
    {graph}
    {selectedNode}
    {selectedAnnotation}
    {activeTool}
    {activeLibrary}
    documentName={displayName}
    {presentationMode}
    {mode}
    onRecordHistory={recordHistory}
    on:nodeSelect={(e) => handleNodeSelect(e.detail.node)}
    on:annotationSelect={(e) => handleAnnotationSelect(e)}
    on:libraryToggle={(e) => handleLibraryToggle(e.detail)}
    on:toolChange={(e) => handleToolChange(e.detail)}
    on:action={(e) => handleMenuAction(e.detail)}
    on:nameChange={(e) => {
      documentName = e.detail;
      hasUnsavedChanges = true;
      updateWindowTitle();
    }}
    on:openNodePanel={(e) => {
      // Get mouse position from event or use center of screen
      if (e.detail?.x && e.detail?.y) {
        mousePosition = { x: e.detail.x, y: e.detail.y };
      } else {
        mousePosition = {
          x: window.innerWidth / 2,
          y: window.innerHeight / 2
        };
      }
      // Open with first available library
      activeLibrary = activeLibrary ? null : 'core';
      activeCategory = null;
    }}
  />

  <CookStatusStrip loading={isGraphLoading} status={cookStatus} />
  {#if missingProjectCredentials.length}
    <div class="credential-warning" role="alert">
      Missing project credentials: {missingProjectCredentials.join(', ')}.
      <button on:click={() => loadProjectSettingsDialog().then(() => projectSettingsOpen = true)}>Open Project Settings</button>
    </div>
  {/if}
  
  {#if activeLibrary || activeCategory}
    <NodePanel
      libraryId={activeLibrary}
      categoryId={activeCategory}
      centerPosition={mousePosition}
      fixedPosition={nodePanelFixedPosition}
      on:addNode={handleAddNode}
      on:selectCategory={handleCategorySelect}
      on:selectLibrary={handleLibrarySelect}
      on:close={() => {
        activeLibrary = null;
        activeCategory = null;
        nodePanelFixedPosition = null;
      }}
    />
  {/if}

  {#if ColorPalette}
    <svelte:component
      this={ColorPalette}
      open={colorPaletteOpen}
      selectionCount={selectedNodesOf(graph, $selectedNodeIds, selectedNode).length}
      on:choose={(e: CustomEvent<string | null>) => { applyNodeColor(e.detail); colorPaletteOpen = false; }}
      on:close={() => (colorPaletteOpen = false)}
    />
  {/if}

  {#if OpenGraphDialog}
    <svelte:component
      this={OpenGraphDialog}
      bind:open={openGraphOpen}
      current={projectGraphFile}
      on:choose={(event: CustomEvent<{ filename: string }>) => handleOpenProjectGraph(event.detail.filename)}
      on:local={() => { openGraphOpen = false; handleOpenProject(); }}
      on:close={() => openGraphOpen = false}
    />
  {/if}

  {#if saveConflict}
    {#key saveConflict}
      {@const conflict = saveConflict}
      <svelte:component
        this={SaveConflictDialog}
        file={conflict.document.file}
        deleted={conflict.deleted}
        choose={(choice: 'theirs' | 'copy', copyName: string) => resolveSaveConflict(conflict, choice, copyName)}
        on:close={() => (saveConflict = null)}
      />
    {/key}
  {/if}

  {#if VersionHistoryDialog}
    <svelte:component
      this={VersionHistoryDialog}
      filename={projectGraphFile}
      bind:open={versionHistoryOpen}
      on:restore={handleRestoreVersion}
      on:close={() => versionHistoryOpen = false}
    />
  {/if}

  {#if SettingsDialog}
    <svelte:component
      this={SettingsDialog}
      bind:open={settingsDialogOpen}
      on:close={() => settingsDialogOpen = false}
    />
  {/if}

  {#if graph && ProjectSettings}
    <svelte:component
      this={ProjectSettings}
      {graph}
      bind:open={projectSettingsOpen}
      on:save={(event: CustomEvent<{ graphName: string; projectName: string; missingCredentials: string[] }>) => {
        documentName = event.detail.graphName || documentName;
        projectManifestName = event.detail.projectName;
        missingProjectCredentials = event.detail.missingCredentials;
        hasUnsavedChanges = true;
        updateWindowTitle();
      }}
      on:close={() => projectSettingsOpen = false}
    />
  {/if}
</div>

<style>
  :global(body) {
    margin: 0;
    padding: 0;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    overflow: hidden;
  }

  .app {
    width: 100vw;
    height: 100vh;
    display: flex;
    flex-direction: column;
    position: relative;
  }

  /* In the layout flow rather than floating: it must not cover a tab bar or a
     menu, and it should be impossible to miss. */
  .build-stale {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 12px;
    padding: 6px 12px;
    background: var(--banner-warn-bg);
    border-bottom: 1px solid var(--banner-warn-border);
    color: var(--banner-warn-text);
    font-size: 12px;
  }

  .build-stale button {
    background: var(--banner-warn-border);
    border: 1px solid var(--banner-warn-hover);
    border-radius: 4px;
    color: var(--banner-warn-text-bright);
    font-size: 12px;
    padding: 2px 10px;
    cursor: pointer;
  }

  .build-stale button:hover {
    background: var(--banner-warn-hover);
  }
  .project-mismatch {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
    padding: 6px 12px;
    background: var(--banner-alert-bg);
    border-bottom: 1px solid var(--border-strong);
    color: var(--banner-alert-text);
    font-size: 12px;
  }

  .project-mismatch code {
    background: var(--shade-strong);
    border-radius: 4px;
    padding: 2px 6px;
    font-size: 11px;
    user-select: all;
  }

  .project-mismatch button {
    background: none;
    border: 1px solid var(--border-strong);
    border-radius: 4px;
    color: inherit;
    font-size: 12px;
    padding: 2px 10px;
    cursor: pointer;
    margin-left: auto;
  }

  .credential-warning { background: var(--banner-alert-bg); color: var(--banner-alert-text); padding: 7px 12px; font-size: 12px; display: flex; gap: 8px; align-items: center; }
  .credential-warning button { margin-left: auto; background: transparent; color: inherit; border: 1px solid currentColor; border-radius: 4px; cursor: pointer; }

  .app :global(.dockview-container) {
    flex: 1;
    width: 100%;
  }

  .app.presentation-mode :global(.dockview-container) {
    height: 100vh;
  }

</style>
