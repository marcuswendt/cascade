<script lang="ts">
  import { editorViewOutput, studioMode } from './editorMode';
  import { registerViewerHost } from './panels/timeline/viewerHost';
  import { cookOverrideKey } from '@/nodes/cookOverrides';
  import { shownPort, shownValue, shownValues } from '@/nodes/loopShown';
  import { looksLikeSvg, svgDataUrl } from './svgPreview';
  import { onMount, onDestroy, tick } from 'svelte';
  import type { Graph } from '@/nodes/Graph';
  import type { Node } from '@/nodes/Node';
  import type { Annotation } from '@/nodes/annotations/Annotation';
  import { coerceImageRef, normalizeType, typeColor } from '@/types/coreTypes';
  import CoreValue from './components/CoreValue.svelte';
  import { inferCascadeType, mediaUrl } from './components/typePresentation';
  import { isStudioPath, isStudioSurface, presentStudioImage, studioImageBytes } from '@/nodes/definition/studioImages';
  import type { GeometryKind } from '@/utils/geometryRaster';
  import { geometryRasterKey, valueFingerprint } from './viewerKeys';
  import SceneViewport from './viewport/SceneViewport.svelte';

  export let graph: Graph | undefined;
  export let selectedNode: Node | null = null;
  export let selectedAnnotation: Annotation | null = null;

  let container: HTMLDivElement;
  /**
   * `scene` is the sixth mode, added 2026-09-09.
   *
   * Marcus's correction: *"I want any node that produces geometry (or svg as a
   * variant of that) to display as a 3D viewport in the viewer panel."* It
   * REPLACES the flat raster for geometry rather than sitting beside it — one
   * way to look at geometry, not two — and `geometryRaster` stays as the
   * fallback for a host with no canvas and for the moment before a scene has
   * been cooked.
   */
  let currentViewer: 'canvas' | 'image' | 'texture' | 'text' | 'typed' | 'scene' | 'empty' = 'empty';
  let displayNode: Node | null = null;
  let displayAnnotation: Annotation | null = null;
  let activeOutputId: string | null = null;
  let typedVersion = 0;
  let portsVersion = 0;
  let portsFingerprint = '';
  /** The chosen piece or step of a loop around the node; another one is no cook. */
  let portsShown: ReturnType<typeof shownValues> = null;

  // Track what's currently rendered to avoid unnecessary DOM updates (prevents flickering)
  let lastRenderedId: string | null = null;
  let lastRenderedContent: string | null = null;
  let lastRenderedViewer: string | null = null;

  // Determine which node/annotation to display
  $: {
    // Priority: selected annotation > selected node > cooking nodes
    if (selectedAnnotation) {
      displayAnnotation = selectedAnnotation;
      displayNode = null;
    } else if (selectedNode) {
      displayNode = selectedNode;
      displayAnnotation = null;
    } else if (graph) {
      // Try to get first cooking node
      const cookingNodesArray = Array.from(graph.cookingNodes || []) as Node[];
      if (cookingNodesArray.length > 0) {
        displayNode = cookingNodesArray[0];
      } else {
        displayNode = null;
      }
      displayAnnotation = null;
    } else {
      displayNode = null;
      displayAnnotation = null;
    }
  }

  /**
   * Tell the scheduler what is on screen, so the selected or pinned node and
   * its inputs cook before sinks nobody is looking at. Only a node chosen for
   * display counts: the "first cooking node" fallback changes every node and
   * would reorder the queue by whatever happened to be running.
   */
  let releaseWatch: (() => void) | null = null;
  let watchedGraph: Graph | undefined;
  let watchedNode: Node | null = null;
  $: {
    const target = displayNode && displayNode === selectedNode ? displayNode : null;
    if (graph !== watchedGraph || target !== watchedNode) {
      releaseWatch?.();
      releaseWatch = graph && target ? graph.scheduler.watch(target) : null;
      watchedGraph = graph;
      watchedNode = target;
    }
  }
  onDestroy(() => {
    releaseWatch?.();
    releaseWatch = null;
  });

  // Watch for cooking nodes changes
  $: if (graph) {
    // Force reactivity when cooking nodes change
    const _ = graph.cookingNodes?.size;
  }

  /**
   * A node that produced an image on disk emits a project-relative PATH, not a
   * DOM image — the pipeline nodes here all do (`path`, `png_path`, and so on).
   * Those never reached the viewer before: a raw path resolved against the app's
   * own origin and came back as index.html, so every render showed as broken or
   * as "No preview available".
   */
  // .npy is here on purpose: the mask, signal, height and density stages emit a
  // float array, and the media route renders one to greyscale. Without it those
  // numeric and geometry stages often have no picture at all, and
  // a pipeline you can't look at halfway through isn't inspectable.
  /** Zoom and pan per node+image, so a re-cook doesn't throw away where you
   *  were looking. Cleared naturally when the page reloads. */
  const viewState = new Map<string, { scale: number; offset: { x: number; y: number }; fitScale: number; userAdjusted: boolean }>();

  const IMAGE_PATH = /\.(png|jpe?g|webp|gif|tiff?|avif|svg|npy)$/i;
  const PATH_PORTS = [
    'path', 'preview', 'image', 'png_path', 'output', 'svg_path',
    'field', 'mask', 'height', 'shading', 'density', 'points',
  ];

  function currentOutputs(version: number): any[] {
    void version;
    // A texture output a cook left unset stays listed: the Viewer says the stage made nothing.
    const cooked = !!displayNode?.cookInfo?.cookCount;
    return displayNode?.outputs?.map((port: any) => shownPort(displayNode!, port)).filter((port: any) => port.value !== undefined || (cooked && normalizeType(port.dataType) === 'texture')) ?? [];
  }

  $: outputPorts = currentOutputs(portsVersion);
  $: {
    const current = outputPorts.find((port: any) => port.id === activeOutputId);
    if (!current) {
      const declared = editorViewOutput(graph?.editor);
      const preferred = (declared?.node === displayNode?.id ? [declared?.port, ...PATH_PORTS] : PATH_PORTS)
        .map(name => outputPorts.find((port: any) => port.name === name))
        .find((port: any) => port && port.value !== undefined) ?? outputPorts.find((port: any) => port.value !== undefined);
      activeOutputId = preferred?.id ?? outputPorts[0]?.id ?? null;
    }
  }
  // Editor mode has no output switcher, so there the declared view output is the one shown.
  $: viewOutput = $studioMode === 'editor' ? editorViewOutput(graph?.editor) : undefined;
  $: activeOutput = (viewOutput?.node === displayNode?.id && outputPorts.find((port: any) => port.name === viewOutput?.port))
    || (outputPorts.find((port: any) => port.id === activeOutputId) ?? null);
  $: activeOutputType = activeOutput
    ? (normalizeType(activeOutput.dataType) === 'any' ? inferCascadeType(activeOutput.value) : normalizeType(activeOutput.dataType))
    : 'any';

  function refreshPorts() {
    const next = displayNode
      ? `${displayNode.id}:${displayNode.cookInfo?.cookCount ?? 0}:${displayNode.outputs?.map((port: any) => `${port.id}=${valueFingerprint(shownValue(displayNode!, port))}`).join('|')}`
      : '';
    const values = displayNode && shownValues(displayNode);
    if (next !== portsFingerprint || values !== portsShown) {
      portsFingerprint = next;
      portsShown = values;
      portsVersion += 1;
      // After the bump has flushed: before it, activeOutput still describes
      // the previous selection, so the old image was re-fetched at the new
      // version (see checkAndEvaluate).
      void tick().then(() => {
        if (!destroyed) refreshMountedImage();
      });
    }
  }

  /**
   * A cook has happened, and the file behind the mounted image may have been
   * rewritten at the SAME path — which is what every Python-backed node does.
   *
   * Nothing downstream of here can notice that on its own: the render key in
   * getContentKey() is the port value, and the guard in renderImage() is the
   * path, so both read "unchanged" and no re-render is attempted. The cook
   * count is the only evidence, and this is where it is already being read.
   *
   * Re-requesting in place rather than re-rendering is deliberate. Rebuilding
   * the <img> is the black flash the render guard exists to prevent, and it is
   * also what made the render key loop when it last carried a cook count.
   * Pointing the same element at new bytes costs one request and no layout.
   */
  function refreshMountedImage() {
    const mounted = container?.querySelector<HTMLElement>('[data-cascade-src]');
    if (!mounted || mounted.dataset.cascadeSrc !== mountedSourceFor()) return;
    const refresh = (mounted as unknown as Record<string, unknown>)[REFRESH_KEY];
    if (typeof refresh === 'function' && mounted.dataset.cascadeVersion !== String(portsVersion)) {
      (refresh as (version: number) => void)(portsVersion);
    }
  }

  function imagePathFromValue(value: unknown): string | null {
    const image = coerceImageRef(value);
    return image && (typeof value !== 'string' || IMAGE_PATH.test(image.path)) ? image.path : null;
  }

  function findImagePath(node: any): string | null {
    if (!node?.outputs) return null;
    if (node === displayNode && activeOutput) {
      const activePath = imagePathFromValue(activeOutput.value);
      if (activePath) return activePath;
    }
    const outputs = node.outputs.map((port: any) => shownPort(node, port));
    const named = PATH_PORTS
      .map(name => outputs.find((p: any) => p.name === name))
      .find((port: any) => imagePathFromValue(port?.value));
    if (named) return imagePathFromValue(named.value);
    const any = outputs.find((port: any) => imagePathFromValue(port?.value));
    return any ? imagePathFromValue(any.value) : null;
  }

  /** Display width in real device pixels, so the preview is sharp on a retina
   * display without ever fetching the full-resolution file. */
  function displayWidth(): number {
    const css = container?.clientWidth || 800;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    return Math.max(320, Math.min(3000, Math.round(css * dpr)));
  }

  // Determine viewer type based on node/annotation
  $: {
    if (displayAnnotation) {
      // Handle annotation display
      const annType = displayAnnotation.type;
      if (annType === 'Image') {
        // Check if image annotation has loaded image in output port
        const outputPort = displayAnnotation.outputs?.find(p => p.name === 'image');
        if (outputPort?.value instanceof HTMLImageElement) {
          currentViewer = 'image';
        } else if ((displayAnnotation as any).src) {
          // Has src but image not loaded yet - still show as image
          currentViewer = 'image';
        } else {
          currentViewer = 'empty';
        }
      } else if (annType === 'Text') {
        currentViewer = 'text';
      } else {
        currentViewer = 'empty';
      }
    } else if (!displayNode) {
      currentViewer = 'empty';
    } else {
      portsVersion;
      // The selected output decides the view. Every other core value uses the
      // shared Svelte presentation layer rather than a JSON/text fallback.
    const outputPort = activeOutput;
      if (outputPort && activeOutputType === 'texture') {
        currentViewer = 'texture';
      } else if (outputPort && outputPort.value !== undefined) {
        if (outputPort.value instanceof HTMLCanvasElement) {
          currentViewer = 'canvas';
        } else if (outputPort.value instanceof HTMLImageElement) {
          currentViewer = 'image';
        } else if (activeOutputType === 'image' && imagePathFromValue(outputPort.value)) {
          currentViewer = 'image';
        } else if (looksLikeSvg(outputPort.value)) {
          // The one string worth looking at rather than reading. Marcus's
          // screenshot of this node showed nine hundred lines of path data.
          currentViewer = 'image';
        } else if (SCENE_KINDS.has(activeOutputType)) {
          // The 3D viewport, and nothing waits for a draw: it renders from the
          // value itself through the same `renderScene` the render node calls,
          // so there is no intermediate raster to be ready or not ready.
          currentViewer = 'scene';
        } else if (GEOMETRY_KINDS.has(activeOutputType) && geometryUrl) {
          // The remaining geometry-ish types, which the scene path
          // cannot promote, still go through the flat raster.
          currentViewer = 'image';
        } else {
          currentViewer = 'typed';
        }
      } else if (displayNode.preview) {
        // Fall back to preview property
        if (displayNode.preview instanceof HTMLCanvasElement) {
          currentViewer = 'canvas';
        } else if (displayNode.preview instanceof HTMLImageElement) {
          currentViewer = 'image';
        } else {
          currentViewer = 'text';
        }
      } else if (findImagePath(displayNode)) {
        currentViewer = 'image';
      } else if (SCENE_KINDS.has(activeOutputType)) {
        currentViewer = 'scene';
      } else if (GEOMETRY_KINDS.has(activeOutputType)) {
        // Points, chains and segments are shown as an image because that is
        // what they are drawn to — which gets them the same pan and zoom as
        // every other stage rather than a second, worse viewport.
        currentViewer = 'image';
      } else {
        currentViewer = 'empty';
      }
    }
  }

  // Render canvas viewer
  function renderCanvas() {
    if (!container || !displayNode) return;

    container.innerHTML = '';

    let canvas: HTMLCanvasElement | null = null;

    // First check output ports directly (bypasses throttled preview for immediate updates)
      const outputPort = activeOutput;
    if (outputPort?.value instanceof HTMLCanvasElement) {
      canvas = outputPort.value;
    }

    // Fall back to preview property if no output port canvas
    if (!canvas && displayNode.preview instanceof HTMLCanvasElement) {
      canvas = displayNode.preview;
    }

    if (canvas) {
      const wrapper = document.createElement('div');
      wrapper.className = 'canvas-viewer';
      wrapper.style.width = '100%';
      wrapper.style.height = '100%';
      wrapper.style.display = 'flex';
      wrapper.style.alignItems = 'center';
      wrapper.style.justifyContent = 'center';
      wrapper.style.background = 'var(--surface-void)';

      const img = document.createElement('img');
      img.src = canvas.toDataURL();
      img.style.maxWidth = '100%';
      img.style.maxHeight = '100%';
      img.style.objectFit = 'contain';
      wrapper.appendChild(img);

      container.appendChild(wrapper);
    }
  }

  /**
   * A stage output you can actually inspect: pan, zoom, and at 100% or above
   * the pixels the stage really produced rather than a fitted-down copy.
   *
   * Checking a render for artifacts is the reason you step through a graph one
   * stage at a time, and a fit-to-frame thumbnail cannot answer that question.
   * So the image is re-requested at the resolution the current zoom needs — the
   * server resizes and re-encodes per request, which is what makes that
   * affordable — and never above the file's own resolution.
   */
  const GEOMETRY_KINDS = new Set(['geometry', 'points', 'lines', 'polyline', 'rects']);

  /**
   * The types the 3D viewport can draw: a scene, and the geometry that promotes
   * to one.
   *
   * Narrower than `GEOMETRY_KINDS` on purpose. `points`, `lines`, `polyline`
   * and `rects` are the older interchange shapes, not `Geometry` — they carry
   * no attributes and `asScene` cannot promote them — so they keep the raster
   * path until something converts them. Sending them to the viewport would draw
   * an empty frame, which is worse than a flat picture.
   */
  const SCENE_KINDS = new Set(['scene', 'geometry']);

  /**
   * What scopes a remembered viewport camera.
   *
   * Node ids are only unique within a graph — two projects both have a
   * `node-1` — so a per-node view keyed on the node alone would hand one
   * project's camera to another project's first node. Studio serves one project
   * per server, so the origin and path identify it without a project store
   * being threaded down here for the sake of a cache key.
   */
  const viewScope = typeof location === 'undefined' ? 'studio' : `${location.host}${location.pathname}`;

  /**
   * Geometry drawn to an image, so it can use the same viewport as everything
   * else — pan, zoom, Fit, 1:1.
   *
   * A pipeline that ends in marks has stages whose output is a point set or a
   * bundle of chains, and those were the ones you could not look at:
   * stipple-points reported seven thousand points and showed nothing at all.
   */
  let geometryUrl: string | null = null;
  /**
   * A data URL for an SVG output, or null.
   *
   * Derived rather than built in the render path, so the URL exists before the
   * mode decision reads it — the geometry path had to fall through to the typed
   * view until its draw finished, and an SVG needs no draw so it should not
   * inherit that wait.
   */
  let svgUrl: string | null = null;
  let geometrySummary = '';
  let geometryKey = '';

  $: svgUrl = looksLikeSvg(activeOutput?.value) ? svgDataUrl(activeOutput.value as string) : null;

  // Draw whenever the selected output is geometry. Reactive rather than driven
  // from the render path: the render needs the image to already exist to decide
  // it has something to show, so asking for it there is a chicken and egg.
  // `portsVersion` is read here rather than inside refreshGeometry so the
  // dependency is a real Svelte one: it advances on every cook of the displayed
  // node, and a cook is the evidence the geometry may have changed.
  // Not for the types the 3D viewport draws: rasterizing thousands of marks to
  // an image nothing mounts is pure cost, and this ran on every cook.
  $: if (activeOutput && GEOMETRY_KINDS.has(activeOutputType) && !SCENE_KINDS.has(activeOutputType)) {
    refreshGeometry(activeOutput, activeOutputType as GeometryKind, portsVersion);
  }

  async function refreshGeometry(port: any, kind: GeometryKind, cookVersion: number) {
    // Drawing thousands of marks is not free, so it happens once per value
    // rather than once per render.
    const key = geometryRasterKey({
      nodeId: displayNode?.id,
      portId: port?.id,
      kind,
      value: port?.value,
      cookVersion,
    });
    if (key === geometryKey) return;
    geometryKey = key;
    try {
      const { rasterizeGeometry } = await import('@/utils/geometryRaster'); // only when there is geometry to draw
      const raster = await rasterizeGeometry(port.value, kind);
      geometryUrl = raster?.url ?? null;
      geometrySummary = raster?.summary ?? '';
    } catch (err) {
      console.warn('[Viewer] could not draw geometry:', err);
      geometryUrl = null;
      geometrySummary = '';
    }
    if (geometryUrl) renderImage();
  }

  /** The image path the viewer should currently be showing, or null when the
   *  current selection isn't a file-backed image. */
  function mountedSourceFor(): string | null {
    if (displayAnnotation) return null;
    if (!displayNode) return null;
    if (displayNode.preview instanceof HTMLImageElement) return null;
    if (geometryUrl && GEOMETRY_KINDS.has(activeOutputType)) return geometryUrl;
    // An SVG document is a picture rather than a wall of source. Riding the
    // image path gives it the same pan, zoom, Fit and 1:1 as every other
    // stage, which is the same argument geometryRaster makes.
    if (svgUrl) return svgUrl;
    return findImagePath(displayNode);
  }

  /** Reload the bytes behind an already-mounted image at a new cook version.
   *  Attached to the element by buildZoomableImage; read by renderImage. */
  const REFRESH_KEY = '__cascadeRefreshVersion';
  /** Set on a canvas only: draw a later cook's texture where this one is. False when it is gone. */
  const PRESENT_KEY = '__cascadePresent';

  /** With `drawn`, the caller draws on the canvas it gets back (textureView.ts) and `source` only names it. */
  function buildZoomableImage(wrapper: HTMLElement, source: string, version?: number, drawn = false) {
    wrapper.style.position = 'relative';
    wrapper.style.overflow = 'hidden';
    wrapper.style.cursor = 'grab';

    // Mutable, because the same element is re-pointed at later cooks of the
    // same file rather than being rebuilt. A captured parameter would leave
    // the zoom refetch and the "original" link on the first cook's bytes.
    let currentVersion = version;

    // A picture still on the GPU is drawn on a canvas; everything else is an <img>.
    const canvas = drawn || isStudioSurface(source) ? document.createElement('canvas') : null;
    const picture = document.createElement('img');
    const img: HTMLElement = canvas ?? picture;
    picture.alt = source;
    img.draggable = false;
    img.dataset.cascadeSrc = source;
    img.dataset.cascadeVersion = String(version ?? 0);
    // Hidden until the first fit. Without this the browser paints the image at
    // its intrinsic size for a frame before the layout is applied, which on a
    // 1400px render is a full-size flash — and because the viewer rebuilds on
    // re-cook, that flash repeated. Also capped, so even that frame can't
    // overflow the panel.
    // top/left pinned to zero on purpose. An absolutely positioned element with
    // neither set falls back to its STATIC position, and this wrapper is a
    // centring flex container — so the browser centred it and then the
    // transform offset it again from there, leaving the image pushed down by
    // exactly half the gap it was supposed to be centred in.
    img.style.cssText =
      'position:absolute;top:0;left:0;transform-origin:0 0;user-select:none;' +
      'visibility:hidden;max-width:100%;max-height:100%;';
    wrapper.appendChild(img);

    const bar = document.createElement('div');
    bar.style.cssText =
      'position:absolute;left:8px;bottom:8px;display:flex;gap:6px;align-items:center;' +
      'font-size:11px;color:var(--text-tertiary);background:var(--shade-strong);padding:3px 8px;border-radius:4px;';
    wrapper.appendChild(bar);

    const zoomText = document.createElement('span');
    bar.appendChild(zoomText);

    function button(text: string, onClick: () => void) {
      const b = document.createElement('button');
      b.textContent = text;
      b.style.cssText =
        'background:none;border:1px solid var(--border);border-radius:3px;color:var(--text-tertiary);' +
        'font-size:10px;padding:1px 5px;cursor:pointer;';
      b.addEventListener('mousedown', (e) => e.stopPropagation());
      b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
      bar.appendChild(b);
      return b;
    }

    // The pixel size of the largest copy loaded. A copy is never wider than was
    // asked for, so only one that came back narrower is known to be all there is.
    let natural = { width: 0, height: 0 };
    let fitScale = 1;
    let scale = 1;
    let offset = { x: 0, y: 0 };
    let loadedWidth = 0;
    let whole = false;

    // Zoom and pan survive a re-render of the same image. The viewer rebuilds
    // whenever the node re-cooks, and losing your position mid-inspection —
    // which is what the viewer is for — made it unusable.
    // An inline source (an SVG) is new on every edit, so its output names it instead.
    const viewKey = `${displayNode?.id ?? 'view'}:${source.startsWith('data:') || canvas ? activeOutput?.id : source}`;
    const saved = viewState.get(viewKey);
    let userAdjusted = saved?.userAdjusted ?? false;

    function remember() {
      viewState.set(viewKey, { scale, offset: { ...offset }, fitScale, userAdjusted });
    }

    function frame() {
      return { width: wrapper.clientWidth || 1, height: wrapper.clientHeight || 1 };
    }

    /** Show the image and drop the pre-load size cap. The cap has to go: with
     *  max-width/max-height still applied the browser first clamps the element
     *  to the panel and THEN applies the transform, so everything ends up scaled
     *  twice — the image sat off-centre and refused to fill after a resize. */
    function reveal() {
      img.style.maxWidth = 'none';
      img.style.maxHeight = 'none';
      img.style.visibility = 'visible';
    }

    function apply() {
      img.style.width = natural.width + 'px';
      img.style.height = natural.height + 'px';
      img.style.transform = 'translate(' + offset.x + 'px,' + offset.y + 'px) scale(' + scale + ')';
      zoomText.textContent = Math.round(scale * 100) + '%';
      // Ask for more pixels once the zoom has outgrown what is loaded. Stepped
      // rather than exact, so a wheel gesture doesn't refetch on every tick.
      const needed = Math.min(whole ? natural.width : 8192, Math.ceil(natural.width * scale * 1.2));
      if (natural.width && needed > loadedWidth * 1.25) {
        loadedWidth = needed;
        if (!canvas && !isStudioPath(source)) picture.src = mediaUrl(source, { width: needed, version: currentVersion, exact: true });
      }
    }

    function fit() {
      const f = frame();
      if (!natural.width || !natural.height) return;
      fitScale = Math.min(f.width / natural.width, f.height / natural.height);
      scale = fitScale;
      offset = {
        x: (f.width - natural.width * scale) / 2,
        y: (f.height - natural.height * scale) / 2,
      };
      userAdjusted = false;
      reveal();
      apply();
      remember();
    }

    function zoomTo(next: number, px: number, py: number) {
      userAdjusted = true;
      const before = scale;
      // 20x is well past useful inspection. The floor used to be fit itself,
      // which meant the wheel simply stopped: you could never pull back far
      // enough to see the whole frame with room around it, or to see where a
      // panned image sits. An eighth of fit is far enough out to be useless
      // and close enough in that the image cannot be lost, and h still snaps
      // back to fit exactly.
      const after = Math.max(fitScale / 8, Math.min(fitScale * 20, next));
      if (after === before) return;
      offset.x = px - ((px - offset.x) * after) / before;
      offset.y = py - ((py - offset.y) * after) / before;
      scale = after;
      apply();
      remember();
    }

    const ZOOM_STEP = 1.25;

    /** Keyboard zoom works from the centre of the panel, since there is no
     *  cursor position to zoom about. */
    function zoomBy(factor: number) {
      const f = frame();
      zoomTo(scale * factor, f.width / 2, f.height / 2);
    }

    /** 100%: one image pixel per screen pixel. Set directly rather than through
     *  zoomTo so it lands exactly, whichever side of fit it falls on. */
    function zoomToActual() {
      if (!natural.width || scale === 1) return;
      const f = frame();
      const px = f.width / 2;
      const py = f.height / 2;
      offset.x = px - (px - offset.x) / scale;
      offset.y = py - (py - offset.y) / scale;
      scale = 1;
      userAdjusted = true;
      apply();
      remember();
    }

    function panBy(dx: number, dy: number) {
      userAdjusted = true;
      offset.x += dx;
      offset.y += dy;
      apply();
      remember();
    }

    wrapper.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = wrapper.getBoundingClientRect();
      zoomTo(scale * Math.exp(-e.deltaY * 0.0015), e.clientX - rect.left, e.clientY - rect.top);
    }, { passive: false });

    // Pointer capture rather than window listeners: a drag that leaves the panel
    // still tracks, and everything is unbound automatically when the element
    // goes away. The previous version watched document.body with a
    // MutationObserver to know when to detach — which meant one observer per
    // render, all of them firing on every DOM change in the app.
    let dragging = false;
    let last = { x: 0, y: 0 };

    wrapper.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement)?.closest('button, a')) return;
      dragging = true;
      last = { x: e.clientX, y: e.clientY };
      wrapper.style.cursor = 'grabbing';
      wrapper.setPointerCapture(e.pointerId);
      e.preventDefault();
    });

    wrapper.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      userAdjusted = true;
      offset.x += e.clientX - last.x;
      offset.y += e.clientY - last.y;
      last = { x: e.clientX, y: e.clientY };
      apply();
      remember();
    });

    const endDrag = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      wrapper.style.cursor = 'grab';
      if (wrapper.hasPointerCapture(e.pointerId)) wrapper.releasePointerCapture(e.pointerId);
    };
    wrapper.addEventListener('pointerup', endDrag);
    wrapper.addEventListener('pointercancel', endDrag);

    wrapper.addEventListener('dblclick', () => fit());

    /**
     * The same zoom keys the graph canvas uses: h fits, + and - step, 0 is 100%,
     * arrows pan.
     *
     * Bound to the wrapper rather than to window on purpose. The viewer rebuilds
     * on every re-cook — measured at 231 rebuilds in eight seconds — so a window
     * listener per build is a leak, while an element listener dies with the
     * element, the same reasoning as the ResizeObserver below.
     */
    wrapper.tabIndex = 0;
    wrapper.style.outline = 'none';

    // Pointer follows key, which is what the wheel already does. Focus is only
    // taken when nothing is being typed into, so passing over the viewer never
    // interrupts a field in the Inspector.
    wrapper.addEventListener('pointerenter', () => {
      const active = document.activeElement as HTMLElement | null;
      const typing = !!active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' ||
        active.isContentEditable);
      if (!typing) wrapper.focus({ preventScroll: true });
    });

    wrapper.addEventListener('keydown', (e) => {
      // A chord is the browser's, Studio's or an `editor.shortcuts` entry.
      if (e.altKey || e.metaKey || e.ctrlKey) return;
      const step = e.shiftKey ? 200 : 40;
      let handled = true;
      if (e.key === 'h' || e.key === 'H') fit();
      else if (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd') zoomBy(ZOOM_STEP);
      else if (e.key === '-' || e.key === '_' || e.code === 'NumpadSubtract') zoomBy(1 / ZOOM_STEP);
      else if (e.key === '0' || e.code === 'Numpad0') zoomToActual();
      else if (e.key === 'ArrowLeft') panBy(step, 0);
      else if (e.key === 'ArrowRight') panBy(-step, 0);
      else if (e.key === 'ArrowUp') panBy(0, step);
      else if (e.key === 'ArrowDown') panBy(0, -step);
      else handled = false;
      if (!handled) return;
      e.preventDefault();
      // The graph binds the same keys on window. Without this both fire and the
      // node view jumps while you are only looking at a render.
      e.stopPropagation();
    });

    button('Fit', () => fit()).title = 'Fit to panel (H)';
    button('1:1', () => zoomToActual()).title = 'Actual pixels, 100% (0)';

    const original = document.createElement('a');
    original.textContent = 'Original';
    original.href = canvas ? '#' : mediaUrl(source, { raw: true, version });
    original.target = '_blank';
    original.rel = 'noopener';
    original.title = source;
    original.style.cssText = 'color:var(--syntax-variable);text-decoration:none;font-size:10px;';
    original.addEventListener('mousedown', (e) => e.stopPropagation());
    if (canvas) original.addEventListener('click', async (event) => {
      event.preventDefault();
      const tab = window.open('about:blank');
      const png = await studioImageBytes(source);
      if (tab && png) tab.location.href = URL.createObjectURL(new Blob([png as BlobPart], { type: 'image/png' }));
    });
    if (!drawn) bar.appendChild(original);

    /**
     * Point this element at a later cook of the same file.
     *
     * Re-requesting rather than rebuilding is deliberate: the rebuild is what
     * the anti-strobe guard in renderImage exists to avoid, and it also throws
     * away the zoom. The <img> keeps its element, its position and its natural
     * size, and only the bytes behind it change.
     */
    (img as unknown as Record<string, unknown>)[REFRESH_KEY] = (next: number) => {
      currentVersion = next;
      img.dataset.cascadeVersion = String(next);
      // An image kept in the page never changes under its path, and may already be dropped.
      if (isStudioPath(source)) return;
      picture.src = mediaUrl(source, { width: loadedWidth || displayWidth(), version: next, exact: true });
      original.href = mediaUrl(source, { raw: true, version: next });
    };

    const arrived = (size: { width: number; height: number }) => {
      whole = size.width < loadedWidth || !!canvas || isStudioPath(source) || /^(data|blob):/.test(source);
      if (natural.width) {
        // Another copy, or a cook at another size: the picture stays where it is on screen.
        const grew = size.width / natural.width, reshaped = Math.abs(size.height / size.width - natural.height / natural.width) > 0.01;
        if (!size.width || (grew === 1 && !reshaped)) return;
        natural = size;
        scale /= grew;
        fitScale /= grew;
        if (reshaped) return fit();
        apply();
        return remember();
      }
      natural = size;
      if (saved && saved.userAdjusted) {
        // Come back to exactly where they were rather than snapping to fit.
        scale = saved.scale;
        fitScale = saved.fitScale;
        offset = { ...saved.offset };
        reveal();
        apply();
      } else {
        fit();
      }
    };
    picture.addEventListener('load', () => arrived({ width: picture.naturalWidth, height: picture.naturalHeight }));

    // The panel is laid out by dockview and is frequently not at its final size
    // when the first image lands — which is how a render ended up pinned small
    // in a corner of a tall panel and stayed there. Refit on every resize until
    // the user zooms or pans, after which their view is left alone.
    const observer = new ResizeObserver(() => {
      if (!natural.width) return;
      if (userAdjusted) return;
      fit();
    });
    // A ResizeObserver holds only a weak reference to its target, so it is
    // collected with the element; no document-wide watch is needed to tear it
    // down, and adding one per render is what made this expensive.
    observer.observe(wrapper);

    loadedWidth = displayWidth();
    if (drawn) return { canvas: canvas!, bar, button, arrived };
    if (!canvas) {
      picture.src = mediaUrl(source, { width: loadedWidth, version, exact: true });
      return;
    }
    const present = (next: string) => {
      const size = presentStudioImage(next, canvas);
      if (!size) return false;
      source = next;
      canvas.dataset.cascadeSrc = original.title = next;
      arrived(size);
      return true;
    };
    canvas.dataset.cascadeOutput = activeOutput?.id;
    (canvas as unknown as Record<string, unknown>)[PRESENT_KEY] = present;
    present(source);
  }

  // Render image viewer
  function renderImage() {
    if (!container) return;

    /**
     * Bail out when the same image is already on screen.
     *
     * Rebuilding tears the <img> out and puts a new one in, so the panel shows
     * its own background for a frame before the replacement decodes — a black
     * flash. Harmless once; at the ~29 renders a second this was running at, it
     * is a strobe. Measured at 231 rebuilds in eight seconds with no re-cook
     * behind them, so the render itself was the loop.
     *
     * Guarding here rather than chasing every reactive statement that might
     * trigger a render is the durable fix: a render with nothing to change
     * should cost nothing, however it was reached.
     */
    const mounted = container.querySelector<HTMLElement>('[data-cascade-src]');
    const wanted = mountedSourceFor();
    if (mounted && wanted && mounted.dataset.cascadeSrc === wanted) {
      /**
       * The path is not the image's identity — the cook is. A Python-backed
       * node rewrites the SAME file on every cook, so this guard matched, took
       * the early return, and the version fix further down was never reached:
       * moving a parameter re-rendered the file on disk and changed nothing on
       * screen. Same path but a newer cook means new bytes, so re-request them
       * in place; same path and the same cook still costs nothing.
       */
      refreshMountedImage();
      return;
    }
    const present = (mounted as unknown as Record<string, unknown> | null)?.[PRESENT_KEY];
    if (typeof present === 'function' && wanted && mounted?.dataset.cascadeOutput === activeOutput?.id && present(wanted)) return;

    container.innerHTML = '';

    let image: HTMLImageElement | null = null;
    let imageSrc: string | null = null;

    // Check if displaying an annotation
    if (displayAnnotation && displayAnnotation.type === 'Image') {
      const outputPort = displayAnnotation.outputs?.find(p => p.name === 'image');
      if (outputPort?.value instanceof HTMLImageElement) {
        image = outputPort.value;
      } else {
        // Try to load from src
        imageSrc = (displayAnnotation as any).src;
      }
    } else if (displayNode) {
      if (displayNode.preview instanceof HTMLImageElement) {
        image = displayNode.preview;
      } else {
        const outputPort = activeOutput;
        if (outputPort?.value instanceof HTMLImageElement) {
          image = outputPort.value;
        } else {
          imageSrc = wanted;
        }
      }
    }

    const wrapper = document.createElement('div');
    wrapper.className = 'image-viewer';
    wrapper.style.width = '100%';
    wrapper.style.height = '100%';
    wrapper.style.display = 'flex';
    wrapper.style.alignItems = 'center';
    wrapper.style.justifyContent = 'center';
    wrapper.style.background = 'var(--surface-void)';

    if (image) {
      const img = image.cloneNode(true) as HTMLImageElement;
      img.style.maxWidth = '100%';
      img.style.maxHeight = '100%';
      img.style.objectFit = 'contain';
      wrapper.appendChild(img);
    } else if (imageSrc) {
      // `portsVersion` advances on every cook, and it has to reach the URL: a
      // Python-backed node rewrites the *same* file path each time, so the
      // <img src> string was identical across cooks and the browser never
      // re-requested it. Moving a parameter re-rendered the file on disk and
      // changed nothing on screen. The version parameter existed and this call
      // was the one place that did not pass it.
      buildZoomableImage(wrapper, imageSrc, portsVersion);
    }

    container.appendChild(wrapper);
  }

  /** Draws a `texture` output. Loaded with the first one shown. */
  let textureView: import('./textureView').TextureView | null = null;
  let textureLoading = false;
  async function renderTexture() {
    if (!container || !displayNode || !activeOutput) return;
    if (textureView) return textureView.show(displayNode, activeOutput);
    container.innerHTML = '';
    if (textureLoading) return;
    textureLoading = true;
    const { TextureView } = await import('./textureView');
    if (destroyed) return;
    textureView = new TextureView(container, (wrapper) => buildZoomableImage(wrapper, `texture:${activeOutput.id}`, 0, true)!);
    if (currentViewer === 'texture') renderTexture();
  }
  // Another output, or a cook: drawing what is already on screen costs nothing.
  $: if (currentViewer === 'texture' && activeOutput) renderTexture();

  // Render text viewer
  function renderText() {
    if (!container) return;

    container.innerHTML = '';

    let content: any = null;

    // Check if displaying an annotation
    if (displayAnnotation && displayAnnotation.type === 'Text') {
      content = (displayAnnotation as any).content || '';
    } else if (displayNode) {
      if (displayNode.preview && !(displayNode.preview instanceof HTMLElement)) {
        content = displayNode.preview;
      } else {
        const outputPort = activeOutput;
        if (outputPort?.value !== undefined) {
          content = outputPort.value;
        }
      }
    }

    if (content !== null) {
      const wrapper = document.createElement('div');
      wrapper.className = 'text-viewer';
      wrapper.style.width = '100%';
      wrapper.style.height = '100%';
      wrapper.style.padding = '16px';
      wrapper.style.overflow = 'auto';
      wrapper.style.background = 'var(--surface-void)';
      wrapper.style.color = 'var(--text-bright)';
      wrapper.style.fontFamily = 'Monaco, Menlo, monospace';
      wrapper.style.fontSize = '12px';
      wrapper.style.lineHeight = '1.6';

      let textContent = '';
      if (typeof content === 'object') {
        try {
          textContent = JSON.stringify(content, null, 2);
        } catch (e) {
          textContent = String(content);
        }
      } else {
        textContent = String(content);
      }

      const pre = document.createElement('pre');
      pre.style.margin = '0';
      pre.style.whiteSpace = 'pre-wrap';
      pre.style.wordBreak = 'break-word';
      pre.textContent = textContent;
      wrapper.appendChild(pre);

      container.appendChild(wrapper);
    }
  }

  // Render empty viewer
  function renderEmpty() {
    if (!container) return;

    container.innerHTML = '';

    const wrapper = document.createElement('div');
    wrapper.className = 'empty-viewer';

    const p1 = document.createElement('p');
    p1.textContent = 'No preview available';
    wrapper.appendChild(p1);

    const p2 = document.createElement('p');
    p2.className = 'hint';
    p2.textContent = 'Select a node or annotation to view its content';
    wrapper.appendChild(p2);

    container.appendChild(wrapper);
  }

  // Update viewer when node/annotation or type changes
  $: {
    displayNode;
    displayAnnotation;
    // Reset render cache so change detection triggers fresh render
    lastRenderedId = null;
    lastRenderedContent = null;
    lastRenderedViewer = null;

    if (currentViewer === 'canvas') {
      renderCanvas();
    } else if (currentViewer === 'image') {
      renderImage();
    } else if (currentViewer === 'text') {
      renderText();
    } else if (currentViewer === 'typed') {
      if (container) container.innerHTML = '';
    } else if (currentViewer !== 'texture') {
      renderEmpty();
    }
  }

  // Generate a lightweight key for change detection (avoid expensive operations)
  function getContentKey(): string | null {
    if (displayAnnotation) {
      if (displayAnnotation.type === 'Image') {
        const outputPort = displayAnnotation.outputs?.find(p => p.name === 'image');
        if (outputPort?.value instanceof HTMLImageElement) {
          return `img:${outputPort.value.src}`;
        }
        return `img:${(displayAnnotation as any).src || 'none'}`;
      } else if (displayAnnotation.type === 'Text') {
        return `text:${(displayAnnotation as any).content || ''}`;
      }
      return null;
    }

    if (!displayNode) return null;

    // The selected port wins over a node-level preview, matching the visible
    // output switcher. Cook count detects in-place object/array replacements
    // without serializing potentially huge geometry or pixel data.
    const outputPort = activeOutput;
    if (outputPort?.value instanceof HTMLCanvasElement) {
      return `canvas:${outputPort.value.width}x${outputPort.value.height}:${displayNode.id}:${displayNode.cookInfo?.cookCount ?? 0}`;
    } else if (outputPort?.value instanceof HTMLImageElement) {
      return `img:${outputPort.value.src}`;
    } else if (GEOMETRY_KINDS.has(activeOutputType) && outputPort?.value !== undefined) {
      // Kick off the draw; the key guard makes a repeat call free. The cook
      // version has to be passed here too — it is what makes a second cook of
      // the same object rebuild the raster, and the whole bug was a key that
      // could not tell two cooks apart.
      refreshGeometry(outputPort, activeOutputType as GeometryKind, portsVersion);
      return geometryUrl ? `geometry:${geometryKey}` : `data:${outputPort.id}:${valueFingerprint(outputPort.value)}`;
    } else if (outputPort?.value !== undefined) {
      // No cook count here. Evaluating the displayed node is what increments it,
      // and the viewer evaluates the displayed node — so including it made the
      // key change on every render, which rebuilt the image, which cooked again.
      // That loop is the flicker. The fingerprint already covers what matters,
      // and node outputs are content-addressed, so different pixels mean a
      // different path. The canvas branch above keeps its cook count: a canvas
      // really is mutated in place and has nothing else to detect.
      return `data:${outputPort.id}:${valueFingerprint(outputPort.value)}`;
    }

    // Use lightweight fingerprints - avoid isDirty and JSON.stringify.
    if (displayNode.preview instanceof HTMLCanvasElement) {
      return `canvas:${displayNode.preview.width}x${displayNode.preview.height}:${displayNode.id}`;
    } else if (displayNode.preview instanceof HTMLImageElement) {
      return `img:${displayNode.preview.src}`;
    } else if (displayNode.preview) {
      const preview = displayNode.preview as any;
      return `preview:${valueFingerprint(preview)}`;
    }

    return null;
  }

  // Trigger lazy evaluation for display node (called on-demand, not polling)
  async function evaluateDisplayNode() {
    if (!displayNode || !displayNode.isDirty) return;
    // See `checkAndEvaluate` below for why a settled failure is skipped.
    if (displayNode.hasSettledFailure) return;

    await displayNode.requestOutput();
    checkForRender();
  }

  // Check if content changed and re-render if needed
  function checkForRender() {
    if (currentViewer === 'texture') void renderTexture();
    else if ((displayNode || displayAnnotation) && currentViewer !== 'empty') {
      const currentId = displayNode?.id || displayAnnotation?.id || null;
      const contentKey = getContentKey();

      const needsRender =
        currentId !== lastRenderedId ||
        currentViewer !== lastRenderedViewer ||
        contentKey !== lastRenderedContent;

      if (needsRender) {
        lastRenderedId = currentId;
        lastRenderedViewer = currentViewer;
        lastRenderedContent = contentKey;

        if (currentViewer === 'canvas') {
          renderCanvas();
        } else if (currentViewer === 'image') {
          renderImage();
        } else if (currentViewer === 'text') {
          renderText();
        } else if (currentViewer === 'typed') {
          typedVersion += 1;
        }
      }
    }
  }

  // Guard to prevent overlapping evaluations
  let isEvaluating = false;

  // Force re-render (bypasses change detection)
  function forceRender() {
    if (currentViewer === 'texture') {
      void renderTexture();
    } else if (currentViewer === 'canvas') {
      renderCanvas();
    } else if (currentViewer === 'image') {
      renderImage();
    } else if (currentViewer === 'text') {
      renderText();
    } else if (currentViewer === 'typed') {
      typedVersion += 1;
    }
  }

  // Check for dirty nodes and trigger evaluation + render
  async function checkAndEvaluate() {
    /**
     * This runs from a throttled check (scheduler events plus a slow safety-net
     * timer, see below), so it is a POLL and not a request — and a node whose execute threw is dirty forever,
     * because a throw never reaches `setCookState('clean')`. Without the
     * `hasSettledFailure` skip, selecting a failing node ran a full
     * `scheduler.flush()` ten times a second for as long as it stayed selected,
     * re-running the failing execute and re-fetching its inputs over the
     * network each time. Measured at 9.3 errors/sec, stopping dead on deselect.
     *
     * The skip is only for inputs identical to the ones that failed. A real
     * change makes the node dirty in the ordinary way and this polls it again,
     * and an explicit `requestOutput` — the Retry button, or the scheduler's own
     * callers — still retries, which is what the transient GPU and network
     * cases need.
     */
    if (displayNode && displayNode.isDirty && !displayNode.hasSettledFailure && !isEvaluating) {
      isEvaluating = true;
      try {
        await displayNode.requestOutput();
        refreshPorts();
        await tick();
        if (destroyed) return;
        // Force re-render after evaluation (content changed even if dimensions didn't)
        forceRender();
      } finally {
        isEvaluating = false;
      }
    } else {
      // No evaluation needed, just check if render needed. The tick lets the
      // reactive statements catch up with refreshPorts first: without it a new
      // selection was rendered against the previous node's activeOutput, the
      // old image was fetched again, and the right one only appeared on the
      // idle poll a second later (12 of 31 selections on cloud-plots).
      refreshPorts();
      await tick();
      if (destroyed) return;
      checkForRender();
    }
  }

  /**
   * Demand-driven checks, replacing a permanent `requestAnimationFrame` pump.
   *
   * Until 2026-10-10 this re-armed a rAF every frame for as long as anything
   * was on display, throttled to a dirty check every 100 ms. The throttle only
   * limited the JS: a rAF that is always pending keeps Chrome's compositor
   * begin-frame source ticking at display rate, so an idle Studio with a node
   * selected woke the renderer and the GPU process ~120 times a second while
   * nothing on screen changed. Measured headless against cascade-logo: 1,250
   * rAF callbacks and 1,200 begin-frames in 10 s of idle; it was the only rAF
   * source in the app.
   *
   * Now a check runs when something can have changed: the scheduler emits on
   * every node cook-state transition (stale, cooking, clean, error), and the
   * display target changing. Both are coalesced and throttled to
   * CHECK_INTERVAL. A slow timer remains as a safety net for value changes
   * that arrive without a state transition, and it stops altogether while the
   * tab is hidden or the panel is off-screen; becoming visible again checks
   * at once. Timers do not request frames, so idle costs no GPU work.
   */
  const CHECK_INTERVAL = 100; // ms, minimum gap between event-driven checks
  const IDLE_POLL = 1000; // ms, safety-net poll while visible and idle
  let checkTimer: ReturnType<typeof setTimeout> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let lastCheckTime = 0;
  let wrapperEl: HTMLDivElement | undefined;
  let panelVisible = true;
  let pageVisible = typeof document === 'undefined' || document.visibilityState !== 'hidden';
  let destroyed = false;

  function canCheck(): boolean {
    return !destroyed && pageVisible && panelVisible;
  }

  function scheduleCheck(immediate = false) {
    if (!canCheck()) return; // resumes via the visibility handlers
    if (checkTimer !== null) {
      if (!immediate) return;
      clearTimeout(checkTimer);
    }
    // A picture drawn straight from the GPU costs the page next to nothing, so it follows every cook.
    const gap = container?.querySelector('canvas[data-cascade-src]') ? 8 : CHECK_INTERVAL;
    const wait = immediate ? 0 : Math.max(0, gap - (performance.now() - lastCheckTime));
    checkTimer = setTimeout(runCheck, wait);
  }

  function runCheck() {
    checkTimer = null;
    if (!canCheck()) return;
    lastCheckTime = performance.now();
    void checkAndEvaluate();
    armIdlePoll();
  }

  function armIdlePoll() {
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = null;
    if (!canCheck() || !(displayNode || displayAnnotation)) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      scheduleCheck();
    }, IDLE_POLL);
  }

  function stopTimers() {
    if (checkTimer !== null) clearTimeout(checkTimer);
    if (idleTimer !== null) clearTimeout(idleTimer);
    if (probeTimer !== null) clearTimeout(probeTimer);
    checkTimer = null;
    idleTimer = null;
    probeTimer = null;
  }

  // Cook-state transitions are the change signal. Re-subscribe if the graph
  // instance is swapped (File > Open).
  let unsubscribeScheduler: (() => void) | null = null;
  let subscribedGraph: Graph | undefined;
  $: if (graph !== subscribedGraph) {
    unsubscribeScheduler?.();
    unsubscribeScheduler = null;
    subscribedGraph = graph;
    if (graph?.scheduler) unsubscribeScheduler = graph.scheduler.subscribe(onCookEvent);
  }

  /**
   * A finished cook of the viewed node skips the throttle. Every scheduler
   * event used to wait out CHECK_INTERVAL, so a slider drag on field-logo's
   * hue showed a frame every ~105 ms while hue cooked every ~50: the Viewer,
   * not the cook, set the cadence.
   *
   * The signal is the node's cook count, not a transition to `clean`: during a
   * drag nearly every cook is superseded by the next input, so it ends `stale`
   * (already set by the invalidation, so no transition is emitted) yet has
   * still rewritten its file. The count moves synchronously after the state
   * change, hence the probe on the next task. One probe per burst of events,
   * and no frame loop: idle emits nothing, so this costs nothing.
   */
  let probeTimer: ReturnType<typeof setTimeout> | null = null;
  let seenNode: Node | null = null;
  let seenCooks = -1;
  function onCookEvent() {
    if (probeTimer !== null || !canCheck()) return;
    probeTimer = setTimeout(() => {
      probeTimer = null;
      const cooks = displayNode?.cookInfo?.cookCount ?? -1;
      const landed = displayNode !== null && displayNode === seenNode && (cooks !== seenCooks || shownValues(displayNode) !== portsShown);
      seenNode = displayNode;
      seenCooks = cooks;
      scheduleCheck(landed);
    }, 0);
  }

  // React to displayNode changes - trigger evaluation when selection changes
  $: if (displayNode || displayAnnotation) {
    scheduleCheck(true);
  }

  onMount(() => {
    const onVisibility = () => {
      pageVisible = document.visibilityState !== 'hidden';
      if (pageVisible) scheduleCheck(true);
      else stopTimers();
    };
    document.addEventListener('visibilitychange', onVisibility);

    // A Dockview tab that is not in front, or a panel scrolled away, has no
    // pixels to update.
    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== 'undefined' && wrapperEl) {
      observer = new IntersectionObserver(entries => {
        const visible = entries.some(entry => entry.isIntersecting);
        if (visible === panelVisible) return;
        panelVisible = visible;
        if (visible) scheduleCheck(true);
        else stopTimers();
      });
      observer.observe(wrapperEl);
    }

    scheduleCheck(true);

    // The Timeline's frame cache pictures cooked frames and replays them over this view.
    const pictured = () => ['texture', 'canvas', 'image'].includes(currentViewer);
    const releaseSurface = registerViewerHost({
      // With the cook's substitutes, so a cook at another size (Fill, FillView.svelte) clears the cache.
      source: () => (displayNode && activeOutput && pictured() ? `${displayNode.id}:${activeOutput.id}:${cookOverrideKey(displayNode)}` : null),
      refresh: async () => { await checkAndEvaluate(); return pictured(); },
      root: () => wrapperEl,
      container: () => container,
    });

    return () => {
      destroyed = true;
      releaseSurface();
      stopTimers();
      textureView?.dispose();
      unsubscribeScheduler?.();
      unsubscribeScheduler = null;
      observer?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  });
</script>

<div class="viewer-wrapper" bind:this={wrapperEl}>
  {#if outputPorts.length > 1 && $studioMode === 'studio'}
    <div class="output-switcher" aria-label="Node outputs">
      {#each outputPorts as output (output.id)}
        <button
          class:active={output.id === activeOutputId}
          on:click={() => (activeOutputId = output.id)}
          title={`${output.name}: ${normalizeType(output.dataType)}`}
        >
          <span class="output-dot" style="background:{typeColor(output.dataType)}"></span>
          {output.name}
        </button>
      {/each}
    </div>
  {/if}

  <!-- Container for canvas/image/text rendering (manipulated via innerHTML) -->
  <div class="viewer" bind:this={container} class:hidden={currentViewer === 'typed' || currentViewer === 'scene'}></div>

  {#if currentViewer === 'scene' && activeOutput}
    <div class="scene-viewer">
      <SceneViewport
        value={activeOutput.value}
        version={portsVersion}
        projectId={viewScope}
        nodeId={displayNode?.id ?? null}
        portId={activeOutput.id}
      />
    </div>
  {/if}

  {#if currentViewer === 'typed' && activeOutput}
    <div class="typed-viewer">
      {#key `${activeOutput.id}-${typedVersion}`}
        <CoreValue type={activeOutputType} value={activeOutput.value} port={activeOutput} node={displayNode} mode="view" version={portsVersion} readOnly />
      {/key}
    </div>
  {/if}

</div>

<style>
  .viewer-wrapper {
    width: 100%;
    height: 100%;
    position: relative;
    background: var(--surface-void);
  }

  .viewer {
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: var(--surface-void);
  }

  .scene-viewer {
    position: absolute;
    inset: 0;
  }

  .viewer.hidden {
    display: none;
  }

  .output-switcher {
    position: absolute;
    z-index: 20;
    top: 8px;
    left: 50%;
    display: flex;
    max-width: calc(100% - 24px);
    overflow-x: auto;
    border: 1px solid var(--border-subtle);
    border-radius: 5px;
    background: var(--surface-popover);
    box-shadow: 0 3px 14px var(--shadow-soft);
    transform: translateX(-50%);
  }

  .output-switcher button {
    display: flex;
    align-items: center;
    gap: 5px;
    flex: none;
    border: 0;
    border-right: 1px solid var(--border-subtle);
    background: transparent;
    color: var(--text-subtle);
    padding: 5px 8px;
    font: 9px ui-monospace, SFMono-Regular, Menlo, monospace;
    cursor: pointer;
  }

  .output-switcher button:last-child { border-right: 0; }
  .output-switcher button:hover { color: var(--text-secondary); background: var(--surface-control); }
  .output-switcher button.active { color: var(--text-bright); background: var(--surface-input); }
  .output-dot { width: 6px; height: 6px; flex: none; border-radius: 50%; }

  .typed-viewer {
    width: 100%;
    height: 100%;
    overflow: auto;
    box-sizing: border-box;
    padding-top: 30px;
    background: var(--surface-void);
  }

  :global(.empty-viewer) {
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    color: var(--text-faintest);
    font-size: 14px;
    text-align: center;
    padding: 32px;
  }

  :global(.empty-viewer p) {
    margin: 8px 0;
  }

  :global(.empty-viewer .hint) {
    font-size: 12px;
    color: var(--text-ghost);
  }

  :global(.canvas-viewer),
  :global(.image-viewer) {
    width: 100%;
    height: 100%;
  }

  :global(.text-viewer) {
    width: 100%;
    height: 100%;
  }

</style>
