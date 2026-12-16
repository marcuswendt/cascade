import type { Vec3Tuple } from "./editor.js";

/**
 * The viewport hook: how a node that draws its own picture (a ray-marcher, a
 * shader, a 2D canvas) tells the Viewer what is in it.
 *
 * A node module may export `viewport` beside `definition` and `execute`. The
 * Viewer calls it in the browser with the node's current props and camera, and
 * draws what it returns over the picture. It must be quick, synchronous and
 * free of side effects: it runs on every redraw, and never during a cook.
 */
export type ViewportHook<P = Readonly<Record<string, unknown>>> = (context: ViewportHookContext<P>) => ViewportScene | null;

export interface ViewportHookContext<P = Readonly<Record<string, unknown>>> {
  readonly nodeId: string;
  readonly props: P;
  /** The camera read from the node's camera props, or the 2D default (picture height 2, centred, y up). */
  readonly camera: ViewportCamera;
  /** Width over height of the picture. */
  readonly aspect: number;
  /** Id of the selected object, when it is one of this node's, or of a node in `inputs`. */
  readonly selected: string | null;
  /**
   * What each connected input port comes from, so a node at the end of a chain
   * can describe what the nodes before it own. Reading it makes the Viewer run
   * the hook again when any of those nodes changes.
   */
  readonly inputs: ViewportInputs;
}

/** By input port name. A port with nothing connected is absent. */
export type ViewportInputs = Readonly<Record<string, ViewportInput>>;

/** A node upstream. Subnets are seen through: this is the node that makes the value. */
export interface ViewportInput {
  readonly nodeId: string;
  /** Its module id, such as `project.Camera`. */
  readonly module: string;
  /** Its props now, with expressions, channels and wired parameters resolved. */
  readonly props: Readonly<Record<string, unknown>>;
  /** What feeds it, in turn. A wire that closes a loop is left out. */
  readonly inputs: ViewportInputs;
  readonly bypassed?: true;
}

/** Prop values by name, for the node the handle or rig names; or a list, when they go to several nodes. */
export type ViewportWrites = Readonly<Record<string, number | string>> | readonly ViewportWrite[];

export interface ViewportWrite {
  /** Defaults to the node the handle or rig names. */
  readonly node?: string;
  readonly name: string;
  readonly value: number | string | readonly number[];
}

/** A right-handed, y-up camera. Perspective unless `orthoHeight` is set. */
export interface ViewportCamera {
  readonly position: Vec3Tuple;
  readonly target: Vec3Tuple;
  readonly up?: Vec3Tuple;
  /** Vertical field of view in degrees. */
  readonly fov?: number;
  /** World units across the picture's height: a parallel projection. */
  readonly orthoHeight?: number;
  /** Magnifies the picture about its centre. */
  readonly zoom?: number;
  /** Moves the frame, not the content, in half picture heights: `[1, 0]` looks one half-height to the right. */
  readonly shift?: readonly [number, number];
}

/** What the node's camera props measure, where that is not the Viewer's default. */
export interface ViewportRig {
  /** The node whose props are the camera: one in `inputs`. Defaults to the viewed node. */
  readonly node?: string;
  /** World units across the picture's height at zoom 1, in a parallel view. Defaults to 2. */
  readonly orthoHeight?: number;
  /** Pan units across the picture's height at zoom 1, in every view. Defaults to what is in view at the origin. */
  readonly panHeight?: number;
}

export interface ViewportScene {
  /** Replaces the camera the Viewer derived, for a node with its own conventions. */
  readonly camera?: ViewportCamera;
  readonly rig?: ViewportRig;
  readonly objects?: readonly ViewportObject[];
  /** Drawing that belongs to no object. */
  readonly guides?: readonly ViewportPrimitive[];
  /** What Frame fits when nothing is selected. Defaults to the objects' bounds together. */
  readonly bounds?: ViewportBounds;
  readonly grid?: Readonly<{ size?: number; step?: number; plane?: "xz" | "xy" | "yz" }>;
  readonly axes?: Readonly<{ length?: number }>;
  /** Object under a world ray, nearest first. Without it, declared bounds are tested. */
  readonly hitTest?: (ray: ViewportRay) => string | null;
  /** Camera prop writes that frame `bounds`, for a node whose camera the Viewer cannot solve. */
  readonly frame?: (bounds: ViewportBounds, aspect: number) => ViewportWrites;
  readonly refine?: ViewportRefine;
}

export interface ViewportObject {
  /** Stable id. For an item of a JSON list it is the item's own id, so the list editor selects the same thing. Unique in the scene, whichever nodes its objects are on. */
  readonly id: string;
  /** The node that owns the object: one in `inputs`. Defaults to the viewed node. */
  readonly node?: string;
  readonly label?: string;
  /** The list prop the object lives in, when it lives in one. */
  readonly prop?: string;
  readonly color?: string;
  /** World position the handles sit on. */
  readonly pivot: Vec3Tuple;
  /** Euler degrees, applied x then y then z. */
  readonly rotation?: Vec3Tuple;
  readonly scale?: Vec3Tuple;
  readonly bounds?: ViewportBounds;
  readonly primitives?: readonly ViewportPrimitive[];
  readonly handles?: Readonly<{ move?: ViewportHandle; rotate?: ViewportHandle; scale?: ViewportHandle }>;
}

export type ViewportBounds =
  | Readonly<{ center: Vec3Tuple; radius: number }>
  | Readonly<{ min: Vec3Tuple; max: Vec3Tuple }>;

export interface ViewportRay {
  readonly origin: Vec3Tuple;
  readonly direction: Vec3Tuple;
}

interface ViewportStroke {
  /** CSS colour. Defaults to the object's. */
  readonly color?: string;
  readonly width?: number;
  readonly dashed?: boolean;
}

/** World coordinates throughout; `width` and `size` are CSS pixels. */
export type ViewportPrimitive =
  | (ViewportStroke & Readonly<{ kind: "line"; points: readonly Vec3Tuple[]; closed?: boolean }>)
  | (ViewportStroke & Readonly<{ kind: "circle"; center: Vec3Tuple; normal: Vec3Tuple; radius: number }>)
  | (ViewportStroke & Readonly<{ kind: "sphere"; center: Vec3Tuple; radius: number }>)
  | Readonly<{ kind: "point"; at: Vec3Tuple; size?: number; color?: string }>
  | Readonly<{ kind: "label"; at: Vec3Tuple; text: string; color?: string }>;

/**
 * Where a handle writes. `target` is one entry per axis (null for an axis that
 * does not move), or a single entry: a scale written once for all axes, or an
 * `[x, y, z]` value written whole. Entries are prop names, or with `item`,
 * dotted paths inside the item of the JSON list in prop `list`, whether the
 * prop holds the list itself or its JSON text. A node that stores the value
 * another way (a direction and a distance) gives `write` instead.
 */
export interface ViewportHandle {
  /** The node the handle reads and writes. Defaults to the object's. */
  readonly node?: string;
  readonly target?: string | readonly [string | null, string | null, string | null];
  /** Prop writes for a new position, rotation or scale, in `unit`s. Pure. Takes the place of `target`. */
  readonly write?: (value: Vec3Tuple) => ViewportWrites;
  readonly list?: string;
  readonly item?: string;
  /** The item field that holds its id. Defaults to `id`. */
  readonly idKey?: string;
  /** World units (move) or degrees (rotate) per unit of the value: 57.29578 for radians, `[1, -1, 1]` for a y that points down. Defaults to 1. */
  readonly unit?: number | Vec3Tuple;
  /** Turns this handle's axes (Euler degrees, x then y then z) where they are not the object's own: a scale along the world axes of an object whose rotation aims its colour. */
  readonly rotation?: Vec3Tuple;
  readonly min?: number;
  readonly max?: number;
}

/**
 * Progressive refine. While someone interacts, `prop` cooks at `moving`; once
 * idle it steps through `levels`, and always ends at the prop's own value. The
 * substitutes are never stored: no undo entry, nothing to save.
 */
export interface ViewportRefine {
  /** The node `prop` is on: one in `inputs`. Defaults to the viewed node. */
  readonly node?: string;
  readonly prop: string;
  readonly moving: number;
  readonly levels?: readonly number[];
  /** Milliseconds without input before refining. Defaults to 250. */
  readonly idle?: number;
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** Whether a refine rule (from a hook or a declaration) can be run. */
export function isViewportRefine(value: unknown): value is ViewportRefine {
  const rule = value as ViewportRefine | null;
  return typeof rule === "object" && rule !== null && typeof rule.prop === "string" && rule.prop !== "" && finite(rule.moving)
    && (rule.node === undefined || typeof rule.node === "string")
    && (rule.levels === undefined || (Array.isArray(rule.levels) && rule.levels.every(finite)))
    && (rule.idle === undefined || (finite(rule.idle) && rule.idle >= 0));
}
