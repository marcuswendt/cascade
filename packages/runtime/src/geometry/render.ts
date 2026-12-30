import {
  POSITION_ATTRIBUTE,
  type Camera,
  type Color,
  type Geometry,
} from "@cascade/contracts";

import { projectionMatrix, viewMatrix } from "../camera/index.js";
import { numericAttribute, readElement } from "./attributes.js";

/**
 * Geometry to a raster, through the camera the render node was given.
 *
 * Step 2 of `PLAN viewport.md`, and the half that matters for correctness. The
 * plan's central rule: **a scene view and a render node must agree, and the
 * only way to guarantee that is both going through `packages/runtime/src/camera`.**
 * If a viewport implements its own matrices, the two disagree about framing and
 * every composition made in one is wrong in the other.
 *
 * So this file owns no projection maths at all. `viewMatrix` and
 * `projectionMatrix` came from the camera module this morning, with Houdini's
 * conventions already in them — down -Z, +Y up, `focal` and `aperture` rather
 * than a field of view. All that happens here is the multiply and the raster.
 *
 * Lines and points here. Solid faces are `shade.ts`, which a host passes in as
 * `shade` so that it is loaded only where something is drawn; packed copies are
 * `copies.ts`, passed in as `copies` for the same reason.
 */

export interface RenderOptions {
  readonly camera: Camera;
  /** Pixels. Independent of the camera's own `resolution`, which describes the
   *  frame the projection assumes — a preview renders small and frames the
   *  same. */
  readonly size: readonly [number, number];
  readonly background?: Color;
  /** Fallback stroke for a primitive with no `Cd`. */
  readonly stroke: Color;
  readonly strokeWidth: number;
  readonly opacity: number;
  /** Radius in pixels for a point with no primitive to belong to. */
  readonly pointRadius: number;
  /** Draw unprimitived points at all. A trail system has thousands and they
   *  are usually noise beside the strokes. */
  readonly drawPoints: boolean;
  /** How to make a canvas. The caller has a host; this file does not. */
  readonly surface: SurfaceFactory;
  /** Draws solid faces: `solidShader()` from `shade.ts`. */
  readonly shade?: SolidShader;
  /** Draws packed copies: `packedLayer` from `shade.ts`. Without it each is a dot. */
  readonly copies?: (geometry: Geometry, options: RenderOptions, surface: DrawingSurface) => Layer;
}

/**
 * A run of primitives at one set of positions: a geometry, or one packed copy
 * of a shape. A copy's is only good until the next is made.
 */
export interface Piece {
  /** What the topology is read from: the geometry, or the copy's shape. */
  readonly source: Geometry;
  readonly data: ArrayLike<number>;
  readonly size: number;
  /** The source's, except that a mirrored copy winds the other way. */
  readonly vertexPoints: Int32Array;
  /** Primitives `from` up to `to`. */
  readonly from: number;
  readonly to: number;
  /** Positions are three-wide in the whole geometry, so faces can be shaded. */
  readonly solid: boolean;
  /** Posed anew for each copy; otherwise the source's own `data`. */
  readonly copy: boolean;
  /** Undefined where the render's own style applies. */
  colour(primitive: number): readonly number[] | undefined;
  width(primitive: number): number | undefined;
}

/** One geometry of the scene as pieces, in the order they are drawn. */
export interface Layer {
  /** Everything whose faces may be shaded. */
  readonly solids: readonly Geometry[];
  pieces(visit: (piece: Piece) => void): void;
  /** The points no line or face claims. */
  dots(visit: (piece: Piece, point: number) => void): void;
}

/**
 * Shades the solid faces of a scene and returns what they hide; undefined,
 * having drawn nothing, when the scene has none.
 */
export type SolidShader = (
  context: DrawingContext,
  surface: DrawingSurface,
  layers: readonly Layer[],
  options: RenderOptions,
) => Occluder | undefined;

/** Where lines and faces are cut, as clip-space w: just in front of the camera. */
export const NEAR_W = 1e-4;

type Part = readonly [low: number, high: number];

export interface Occluder {
  /** The source's primitives that are drawn as surfaces. */
  faces(source: Geometry): Uint8Array | undefined;
  /**
   * Add to the path the parts of a segment no surface is in front of. `part` is
   * how much of the segment there is, as shares of its length.
   */
  line(path: LinePath, piece: Piece, from: number, to: number, part?: Part): void;
  hidden(piece: Piece, point: number): boolean;
}

/**
 * The canvas surface this needs, declared rather than imported.
 *
 * `packages/runtime` compiles with `lib: ["ES2022"]` and no DOM, deliberately:
 * it is the host-agnostic half of the system and a `dom` lib would let a DOM
 * assumption into it by accident. So rather than widening that, this states the
 * dozen members it actually uses. Both hosts satisfy it — the browser natively,
 * the headless host through @napi-rs/canvas — and the narrow shape is also the
 * documentation of what a future host would have to provide.
 */
export interface DrawingSurface {
  readonly width: number;
  readonly height: number;
  getContext(kind: "2d"): DrawingContext | null;
  /** How the raster leaves: both hosts return a PNG blob, and the asset
   *  capability takes bytes. */
  convertToBlob(options?: { type?: string }): Promise<{ arrayBuffer(): Promise<ArrayBuffer> }>;
}

export interface DrawingContext {
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  globalAlpha: number;
  fillRect(x: number, y: number, width: number, height: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(x: number, y: number, radius: number, from: number, to: number): void;
  stroke(): void;
  fill(): void;
  getImageData(x: number, y: number, width: number, height: number): { data: Uint8ClampedArray };
  putImageData(image: { data: Uint8ClampedArray }, x: number, y: number): void;
}

export type LinePath = Pick<DrawingContext, "moveTo" | "lineTo">;

/** Pixels. Too short to see, long enough for every canvas library to draw the round caps, on frames up to 100,000 wide. */
const DOT_LENGTH = 0.01;

/**
 * The path lines are added to. A line seen exactly end-on has no length, and canvas libraries disagree on whether
 * that draws its caps or nothing (@napi-rs/canvas 1.0.8 draws them, 1.2.1 does not). Here it is always a dot.
 */
function linePath(context: DrawingContext): LinePath & { end(): void } {
  let x = 0;
  let y = 0;
  let lined = false;
  let long = false;
  const end = (): void => {
    if (lined && !long) context.lineTo(x + DOT_LENGTH, y);
    lined = long = false;
  };
  return {
    end,
    moveTo(toX, toY) {
      end();
      context.moveTo((x = toX), (y = toY));
    },
    lineTo(toX, toY) {
      context.lineTo(toX, toY);
      lined = true;
      long ||= Math.abs(toX - x) >= DOT_LENGTH || Math.abs(toY - y) >= DOT_LENGTH;
    },
  };
}

/**
 * Where a surface comes from, injected rather than reached for.
 *
 * The first version called `new OffscreenCanvas(...)` directly and it was the
 * wrong structure twice over. `packages/runtime` is the host-agnostic half of
 * the system, so a global is exactly the assumption it should not make — and
 * the test environment proved it immediately with *"OffscreenCanvas is not
 * defined"*, because the global is installed by the CLI host and by the
 * browser, not by node.
 *
 * So the host assumption lives in the node that has a host, and this file
 * takes a factory. Which also makes the renderer testable, and a renderer that
 * cannot be tested without a browser is the thing `PLAN viewport` argues
 * against building.
 */
export type SurfaceFactory = (width: number, height: number) => DrawingSurface;

/**
 * A canvas the host already has.
 *
 * Both hosts supply `OffscreenCanvas` — the browser natively, the headless host
 * through @napi-rs/canvas — which is why the node is `portable` with no
 * capability for drawing and only needs `assets` to write the result.
 */
function css(colour: Color): string {
  const [r, g, b, a = 1] = colour as unknown as readonly number[];
  return `rgba(${Math.round(r! * 255)}, ${Math.round(g! * 255)}, ${Math.round(b! * 255)}, ${a})`;
}

/** The picture before anything is drawn on it: its size, and the background. */
export function startSurface(options: Pick<RenderOptions, "size" | "background" | "surface">) {
  const [width, height] = options.size;
  const canvas = options.surface(
    Math.max(1, Math.round(width)),
    Math.max(1, Math.round(height)),
  );
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no 2D context on this surface");

  if (options.background && (options.background as unknown as readonly number[])[3]! > 0) {
    context.fillStyle = css(options.background);
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  return { canvas, context };
}

/**
 * A scene onto one surface: the background once, then every geometry through
 * the same camera.
 *
 * Separate from `renderGeometry` only in that it draws N of them. The surface,
 * the background and the matrices are set up once, which is the reason this is
 * a function rather than a loop at the call site — a loop there would produce a
 * surface per geometry and composite them, and compositing straight alpha over
 * straight alpha darkens every overlap.
 */
export function renderScene(
  geometry: readonly Geometry[],
  options: RenderOptions,
): DrawingSurface {
  const { canvas, context } = startSurface(options);
  const layers = geometry.map((one) =>
    one.packed && options.copies ? options.copies(one, options, canvas) : plainLayer(one),
  );
  const solid = options.shade?.(context, canvas, layers, options);
  for (const layer of layers) drawLayer(context, canvas, layer, options, solid);
  return canvas;
}

/** One geometry through a camera, on its own surface. */
export function renderGeometry(
  geometry: Geometry,
  options: RenderOptions,
): DrawingSurface {
  return renderScene([geometry], options);
}

/** A byte for each point of a primitive with two vertices or more: those get no dot. */
export function claimedPoints({ pointCount, primitiveCount, topology }: Geometry): Uint8Array {
  const { vertexPoints, offsets } = topology;
  const claimed = new Uint8Array(pointCount);
  for (let primitive = 0; primitive < primitiveCount; primitive += 1) {
    const to = offsets[primitive + 1]!;
    if (to - offsets[primitive]! < 2) continue;
    for (let vertex = offsets[primitive]!; vertex < to; vertex += 1) claimed[vertexPoints[vertex]!] = 1;
  }
  return claimed;
}

/** A whole geometry as one piece. */
export function plainLayer(geometry: Geometry): Layer {
  const position = geometry.point[POSITION_ATTRIBUTE];
  if (!position || position.storage === "string")
    return { solids: [], pieces: () => {}, dots: () => {} };
  // Validated to the sizes the style vocabulary declares, so a `Cd` with three
  // components is refused rather than read as a colour with a missing channel.
  // That rule is PLAN geometry's and SvgExport already enforces it; a renderer
  // that was laxer would draw what the exporter refuses.
  const colours = () => numericAttribute(geometry.primitive.Cd, "primitive.Cd", [4]);
  const widths = () => numericAttribute(geometry.primitive.width, "primitive.width", [1]);
  let cd: ReturnType<typeof colours>;
  let width: ReturnType<typeof widths>;
  const piece: Piece = {
    source: geometry,
    data: position.data as ArrayLike<number>,
    size: position.size,
    vertexPoints: geometry.topology.vertexPoints,
    from: 0,
    to: geometry.primitiveCount,
    solid: position.size >= 3,
    copy: false,
    colour: (primitive) => (cd ? readElement(cd, primitive) : undefined),
    width: (primitive) => (width ? readElement(width, primitive)[0] : undefined),
  };
  return {
    solids: piece.solid ? [geometry] : [],
    pieces: (visit) => {
      cd = colours();
      width = widths();
      visit(piece);
    },
    dots: (visit) => {
      const claimed = claimedPoints(geometry);
      for (let point = 0; point < geometry.pointCount; point += 1)
        if (!claimed[point]) visit(piece, point);
    },
  };
}

/**
 * The part of a segment with one end behind the camera that is in front of it,
 * and in the frame or `reach` pixels around it: cut at the near plane alone, an
 * end can be millions of pixels away. The ends are clip-space x, y and w.
 * `drawLines.ts` in Studio has the same rule for the graphics card.
 */
function visiblePart(a: ArrayLike<number>, b: ArrayLike<number>, reach: number, { width, height }: DrawingSurface): Part | undefined {
  let low = 0;
  let high = 1;
  /** Keep where a value that is `p` at one end and `q` at the other is not negative. */
  const keep = (p: number, q: number): void => {
    if (p < 0 && q < 0) high = -1;
    else if (p < 0) low = Math.max(low, p / (p - q));
    else if (q < 0) high = Math.min(high, p / (p - q));
  };
  keep(a[2]! - NEAR_W, b[2]! - NEAR_W);
  [width, height].forEach((size, axis) => {
    const room = 1 + (2 * reach) / size;
    keep(room * a[2]! + a[axis]!, room * b[2]! + b[axis]!);
    keep(room * a[2]! - a[axis]!, room * b[2]! - b[axis]!);
  });
  return low <= high ? [low, high] : undefined;
}

/**
 * Draw one layer onto a context that is already sized and cleared.
 *
 * The matrices are rebuilt per layer rather than hoisted, and that is
 * deliberate: it costs two small matrix builds per geometry and it keeps this
 * function a pure function of its arguments, so a caller cannot pass a view
 * matrix that disagrees with the camera it also passed.
 */
function drawLayer(
  context: DrawingContext,
  canvas: DrawingSurface,
  layer: Layer,
  options: RenderOptions,
  solid?: Occluder,
): void {
  // Column-major, GLSL convention, matching the camera module's own output.
  const v = viewMatrix(options.camera);
  const p = projectionMatrix(options.camera);
  /** Clip-space x, y and w. */
  const clip = ({ data, size }: Piece, point: number, out: Float64Array, at: number): void => {
    const x = Number(data[point * size]);
    const y = Number(data[point * size + 1]);
    const z = size >= 3 ? Number(data[point * size + 2]) : 0;
    const wx = v[0]! * x + v[4]! * y + v[8]! * z + v[12]!;
    const wy = v[1]! * x + v[5]! * y + v[9]! * z + v[13]!;
    const wz = v[2]! * x + v[6]! * y + v[10]! * z + v[14]!;
    const w = p[3]! * wx + p[7]! * wy + p[11]! * wz + p[15]!;
    out[at] = p[0]! * wx + p[4]! * wy + p[8]! * wz + p[12]!;
    out[at + 1] = p[1]! * wx + p[5]! * wy + p[9]! * wz + p[13]!;
    out[at + 2] = w;
  };
  const pixelX = (x: number, w: number): number => (x / w + 1) * 0.5 * canvas.width;
  const pixelY = (y: number, w: number): number => (1 - (y / w + 1) * 0.5) * canvas.height;
  /** Pixel x and y, and clip-space w: at or below zero is behind the camera. */
  const project = (piece: Piece, point: number, out: Float64Array, at: number): void => {
    clip(piece, point, out, at);
    // The perspective divide. `w` is kept so a segment with one vertex behind
    // the camera can be cut rather than drawn mirrored — which is what
    // dividing by a negative w produces, and it looks like a plausible line.
    const w = out[at + 2]!;
    out[at] = pixelX(out[at]!, w);
    out[at + 1] = pixelY(out[at + 1]!, w);
  };
  const path = linePath(context);
  const ends = [new Float64Array(3), new Float64Array(3)] as const;
  /** Add the visible part of a segment with one end behind the camera; true if the path is now at `to`. */
  const crossing = (piece: Piece, from: number, to: number, open: boolean): boolean => {
    const [a, b] = ends;
    clip(piece, from, a, 0);
    clip(piece, to, b, 0);
    const part = visiblePart(a, b, context.lineWidth / 2 + 2, canvas);
    if (!part) return false;
    if (solid) {
      solid.line(path, piece, from, to, part);
      return false;
    }
    const [low, high] = part;
    const mix = (i: number, t: number): number => a[i]! + (b[i]! - a[i]!) * t;
    if (!open || low > 0) path.moveTo(pixelX(mix(0, low), mix(2, low)), pixelY(mix(1, low), mix(2, low)));
    path.lineTo(pixelX(mix(0, high), mix(2, high)), pixelY(mix(1, high), mix(2, high)));
    return high === 1;
  };

  context.lineCap = "round";
  context.lineJoin = "round";
  context.globalAlpha = options.opacity;

  let own: Float64Array | undefined;
  let posed = new Float64Array(0);
  layer.pieces((piece) => {
    const { source, vertexPoints } = piece;
    const { offsets, closed } = source.topology;
    const count = source.pointCount;
    // Projected only once something is to be stroked: a surface needs none.
    let projected: Float64Array | undefined;
    const projectAll = (): Float64Array => {
      if (!piece.copy && own) return own;
      if (piece.copy && posed.length < count * 3) posed = new Float64Array(count * 3);
      const out = piece.copy ? posed : (own = new Float64Array(count * 3));
      for (let point = 0; point < count; point += 1) project(piece, point, out, point * 3);
      return out;
    };
    const faces = piece.solid ? solid?.faces(source) : undefined;

    for (let primitive = piece.from; primitive < piece.to; primitive += 1) {
      const from = offsets[primitive]!;
      const to = offsets[primitive + 1]!;
      if (to - from < 2 || faces?.[primitive]) continue;

      projected ??= projectAll();
      const colour = piece.colour(primitive);
      context.strokeStyle = css((colour as Color | undefined) ?? options.stroke);
      context.lineWidth = piece.width(primitive) ?? options.strokeWidth;

      context.beginPath();
      // `open`: the path has reached the vertex before this one.
      let open = false;
      let last = -1;
      const end = closed[primitive] === 1 ? to + 1 : to;
      for (let vertex = from; vertex < end; vertex += 1) {
        const point = vertexPoints[vertex === to ? from : vertex]!;
        const at = point * 3;
        const ahead = !(projected[at + 2]! <= 0);
        if (last >= 0 && ahead === projected[last * 3 + 2]! <= 0) open = crossing(piece, last, point, open);
        else if (ahead && open) {
          if (solid) solid.line(path, piece, last, point);
          else path.lineTo(projected[at]!, projected[at + 1]!);
        }
        if (ahead && !open) path.moveTo(projected[at]!, projected[at + 1]!);
        open = ahead;
        last = point;
      }
      path.end();
      context.stroke();
    }
  });

  // Only points no primitive claimed. A trail system has thousands of
  // vertices and drawing a dot on every one buries the strokes.
  if (options.drawPoints && options.pointRadius > 0) {
    context.fillStyle = css(options.stroke);
    const at = new Float64Array(3);
    layer.dots((piece, point) => {
      project(piece, point, at, 0);
      if (at[2]! <= 0 || solid?.hidden(piece, point)) return;
      context.beginPath();
      context.arc(at[0]!, at[1]!, options.pointRadius, 0, Math.PI * 2);
      context.fill();
    });
  }
}

/** The raster as PNG bytes, for the asset capability. */
export async function renderToPng(surface: DrawingSurface): Promise<Uint8Array> {
  const blob = await surface.convertToBlob({ type: "image/png" });
  return new Uint8Array(await blob.arrayBuffer());
}
