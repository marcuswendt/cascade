import type {
  CapabilityMap,
  CascadeAbortSignal,
  NodeCapabilityName,
  ProgressReporter,
} from "./capabilities.js";
import type { BundleFieldDefinition, BundleFieldDefinitions } from "./bundle.js";
import type {
  AlsoAcceptedType,
  CascadeType,
  CoreType,
  JsonValue,
  NamespacedType,
  SerializableValueForType,
  ValueForType,
} from "./values.js";

/**
 * What a node is for, in one word, so a library of hundreds can be browsed and
 * searched (`cascade help node --category <c>`, MCP `node_help`).
 *
 * - `load` brings a picture or file in; `export` writes one out;
 * - `adjust` changes the pixels of one image (colour, blur, grain, transform);
 * - `mask` makes or reshapes a matte; `composite` combines images;
 * - `layout` places images on a page, sheet or grid; `type` sets text;
 * - `generate` makes pixels or geometry from nothing; `upscale` raises resolution;
 * - `video` is frames, clips and encoding; `analysis` measures or asserts;
 * - `data` is values, bundles, series and routing that carry no picture;
 * - `project` is a node made for one client or job: hidden
 *   from the default list, shown with `--all` or `--category project`.
 */
export const NODE_CATEGORIES = [
  "load",
  "adjust",
  "mask",
  "composite",
  "layout",
  "type",
  "generate",
  "upscale",
  "export",
  "video",
  "analysis",
  "data",
  "project",
] as const;
export type NodeCategory = (typeof NODE_CATEGORIES)[number];

/** The outlines Studio can draw a node with. `box` is the default. */
export const NODE_SHAPES = ["box", "pill", "dome", "cup", "leaf"] as const;
export type NodeShape = (typeof NODE_SHAPES)[number];

/**
 * How an old module id maps onto its keeper: `props` renames old prop names to
 * new ones, `set` pins prop values the old node implied (an engine, a preset).
 * A value the graph sets explicitly always wins over `set`.
 */
export interface NodeAlias {
  /** Keeper module id; only used by a project `aliases` map. */
  readonly module?: string;
  readonly props?: Readonly<Record<string, string>>;
  /** Old port name -> new port name (inputs and outputs); connections to the node are rewired. */
  readonly ports?: Readonly<Record<string, string>>;
  readonly set?: Readonly<Record<string, unknown>>;
}
/** One entry of a definition's `replaces`: the old module id plus its map. */
export interface NodeReplacement extends NodeAlias {
  readonly module: string;
}
export type RuntimeEnvironment ="portable" | "browser" | "server";
export type CapabilityForEnvironment<E extends RuntimeEnvironment> =
  E extends "portable"
    ? "assets" | "media" | "gpu"
    : E extends "browser"
      ? "assets" | "media" | "gpu"
      : "files" | "assets" | "media" | "python" | "shell" | "gpu";
export type DataTypeForEnvironment<E extends RuntimeEnvironment> =
  E extends "server" ? Exclude<CascadeType, "texture"> : CascadeType;
type ControlFor<T extends CascadeType> = T extends "float"
  ? "number" | "slider" | "range"
  : T extends "int"
    ? "int" | "slider" | "range"
    : T extends "bool"
      ? "boolean"
      : T extends "string"
        ? "text" | "textarea" | "select"
        : T extends "vec2" | "vec3" | "vec4" | "vec2i" | "vec3i" | "vec4i"
          ? "vector"
          : T extends "mat2" | "mat3" | "mat4"
            ? "matrix"
            : T extends "color"
              ? "color"
              : T extends "image"
                ? "image"
                : T extends "asset"
                  ? "asset" | "select"
                  : T extends "texture"
                    ? never
                    : "select";
/**
 * `min`, `max` and `step`, for the types whose components are numbers.
 *
 * The vectors are included, and were not: they typed all three as `never`, so
 * the six vector types could not carry a range at all. Nothing exercised it
 * because no builtin vec prop has one — but Marcus's standing rule is that
 * anything with an x and a y is one `vec2` rather than two floats, and two
 * floats *can* carry a range while the `vec2` they became could not. So
 * following the convention cost the Inspector its clamp and its drag
 * granularity every time: `field-io-gradient-logo.offset` lost −1..1 step
 * 0.005, `offset.offset` lost −2..2, `ripple.centre` lost −1..2, and every
 * remaining vector candidate across the sketches carries a range too.
 *
 * One range for all components, not one per component. A per-component tuple
 * is a real design question — an `x` and a `y` with different limits is a
 * legitimate thing to want — but it is a second shape for this field and every
 * reader would have to handle both, so it waits for a case that needs it
 * rather than being guessed at now.
 *
 * Matrices stay excluded. Their control is a grid of components with an
 * identity button, and a range across a transform's cells is not a thing
 * anybody has asked for.
 */
type NumericMetadata<T extends CascadeType> = T extends
  | "float"
  | "int"
  | "vec2"
  | "vec3"
  | "vec4"
  | "vec2i"
  | "vec3i"
  | "vec4i"
  ? { readonly min?: number; readonly max?: number; readonly step?: number }
  : { readonly min?: never; readonly max?: never; readonly step?: never };
type AcceptMetadata<T extends CascadeType> = T extends "image" | "asset"
  ? { readonly accept?: readonly string[] }
  : { readonly accept?: never };
/**
 * One choice on a select control: the bare value, or the value with the words
 * a person reads.
 *
 * The labelled form exists because losing it cost something real. Converting
 * `image-superres` turned *"Off (pass through) / Local — Real-ESRGAN /
 * Magnific — costs money"* into `off` / `local` / `magnific`, and that third
 * label carried **the only warning that one of the three engines spends money
 * per call**. A lost display name is a papercut; a lost cost warning is a
 * bill. Six props across the sketches had lost their labels by the time this
 * landed, and that one is why it was not deferred any longer.
 *
 * A bare value stays legal, and reads as "the value is the label" — which is
 * true of most enums and is what every existing definition means.
 */
export type SelectOption<T extends CascadeType> =
  | SerializableValueForType<T>
  | Readonly<{
      value: SerializableValueForType<T>;
      label: string;
      /** Greyed out but visible: an option that exists and cannot be picked
       *  here, which is more informative than one that is simply absent. */
      disabled?: boolean;
    }>;
type SelectMetadata<T extends CascadeType> =
  | {
      readonly control?: Exclude<ControlFor<T>, "select">;
      readonly options?: never;
    }
  | {
      readonly control: Extract<ControlFor<T>, "select">;
      readonly options?: readonly SelectOption<T>[];
    };

/**
 * Bundle ports name an optional `schema`, and declare fields from both ends:
 * a producer declares what it carries (`fields: { dpi: "float" }`), a consumer
 * the fields it reads (`fields: ["dpi"]`). A consumer that declares its fields
 * sees only those and, in Studio, re-cooks only when one of them changed. See
 * `bundle.ts`.
 */
type BundleInputMetadata<T extends CascadeType> = T extends "bundle"
  ? { readonly schema?: string; readonly fields?: readonly string[] }
  : { readonly schema?: never; readonly fields?: never };
/**
 * A `vec3` input that also takes a `vec2` or a `float`, wired or saved, so a
 * node can gain a third dimension without breaking older graphs. The body gets
 * the value as given; `widenToVec3` makes it three numbers.
 */
type AlsoAcceptsMetadata<T extends CascadeType> = [T] extends ["vec3"]
  ? { readonly alsoAccepts?: readonly AlsoAcceptedType[] }
  : { readonly alsoAccepts?: never };
type BundleOutputMetadata<T extends CascadeType> = T extends "bundle"
  ? { readonly schema?: string; readonly fields?: BundleFieldDefinitions }
  : { readonly schema?: never; readonly fields?: never };

export interface TriggerInputDefinition {
  readonly kind: "trigger";
  readonly description?: string;
}
export type DataInputDefinition<T extends CascadeType> = {
  readonly kind: "data";
  readonly type: T;
  readonly default?: SerializableValueForType<T>;
  readonly description?: string;
  readonly variadic?: boolean;
} & NumericMetadata<T> &
  AcceptMetadata<T> &
  SelectMetadata<T> &
  AlsoAcceptsMetadata<T> &
  BundleInputMetadata<T>;
export type InputDefinitionFor<E extends RuntimeEnvironment> =
  | TriggerInputDefinition
  | {
      [T in DataTypeForEnvironment<E>]: DataInputDefinition<T>;
    }[DataTypeForEnvironment<E>];
export interface TriggerOutputDefinition {
  readonly kind: "trigger";
  readonly description?: string;
}
export type DataOutputDefinition<T extends CascadeType> = {
  readonly kind: "data";
  readonly type: T;
  readonly description?: string;
} & BundleOutputMetadata<T>;
export type OutputDefinitionFor<E extends RuntimeEnvironment> =
  | TriggerOutputDefinition
  | {
      [T in DataTypeForEnvironment<E>]: DataOutputDefinition<T>;
    }[DataTypeForEnvironment<E>];
export type PropDataType = Exclude<CoreType, "texture"> | NamespacedType;
export type PropDefinition<T extends PropDataType> = {
  readonly type: T;
  readonly default: SerializableValueForType<T>;
  readonly label?: string;
  readonly description?: string;
  /**
   * An expression the prop starts with, so a node can come out of the box
   * already moving — `sine-oscillator` and `ripple` baked in `$T` as dynamic
   * nodes and shipped a static 0 once converted, which is what this restores.
   * Marcus's decision, 2026-09-08, asked as a taste question about his own
   * tool: a node like that should self-animate when dropped.
   *
   * **It is a default, so it loses to a stored value like any other.** A
   * document that saved a plain number for this prop keeps that number and
   * does not silently start animating on load. That is the mirror of the
   * dropped-`params` fault: whatever the author set has to win, and the test
   * for this asserts the losing case rather than the winning one.
   *
   * Applied only when the document stored nothing at all for the prop. It is a
   * real expression once applied, not a hidden fallback — visible in the
   * Inspector, editable, and deletable, which is how a stored expression
   * already reads and the only version that does not lie about where the
   * number came from.
   */
  readonly expression?: string;
  /**
   * Render this prop as a button that fires a named action, rather than as an
   * editable field.
   *
   * It exists because converting a node removed a button. A project's picker node
   * declared `action: 'panel:<picker>'` as a dynamic node, which the
   * Inspector renders from `parameter.options.action`; the v1 adapter built its
   * options from `label`, `min`, `max`, `step` and `options` only, so the
   * Moment picker quietly became a two-step job through the panel menu instead
   * of one click on the node. Nothing broke — the panel falls back to the
   * selected node and reads the same prop — which is exactly why nobody would
   * have noticed from a test.
   *
   * The value is the action name the host dispatches. Cascade does not
   * interpret it; a `panel:` prefix is a Studio convention, not a contract.
   */
  readonly action?: string;
  /**
   * This string prop is the path of a file the node reads. `cascade check` and
   * the start of `cascade run` then refuse a graph whose file is missing or
   * unreadable, naming the node and the prop, before anything cooks. An empty
   * value, or a prop driven by an expression, is not checked. String props only.
   */
  readonly file?: T extends "string" ? true : never;
} & NumericMetadata<T> &
  AcceptMetadata<T> &
  SelectMetadata<T>;
export type AnyPropDefinition = {
  [T in PropDataType]: PropDefinition<T>;
}[PropDataType];
export interface NodeDefinitionForEnvironment<E extends RuntimeEnvironment> {
  readonly apiVersion: 1;
  readonly runsOn: E;
  /**
   * Declares that authored nodes may use this node as their parent.
   *
   * `subnet` is a **grouping**: the children are ordinary nodes in the one flat
   * graph, cooked once each in the usual dependency order, and the container is
   * a boundary for display and for `cascade.core.Input`/`Output` to bind to.
   *
   * `feedback` is an **evaluation construct**: the children are removed from the
   * main order and re-run once per step by the container, with the previous
   * step's result entering through `cascade.core.Previous`. It exists because a
   * simulation is the one thing a pure DAG cannot express — which is why Houdini
   * made its Solver SOP special too — and Marcus asked for it on 2026-09-09,
   * wanting to dive into a particle node and see its forces as nodes.
   *
   * The distinction is load-bearing for correctness, not just for scheduling: a
   * `subnet` child's output is read once and is a function of the graph, while a
   * `feedback` child's output is read N times and is a function of the graph
   * *and* the step. Anything that caches on a node's inputs has to know which
   * kind it is looking at.
   *
   * `foreach` is also an **evaluation construct**, but its steps are independent:
   * the children run once per piece of the input, and a piece **cannot read
   * another piece's result**. That promise is what lets pieces run on separate
   * workers later. Only the piece's own values pass in (through the piece node),
   * and the container merges the results in piece order.
   */
  readonly container?: "subnet" | "feedback" | "foreach";
  readonly capabilities?: readonly CapabilityForEnvironment<E>[];
  /**
   * What the node uses when the host has it, and cooks without when it does
   * not. `context.capabilities.gpu` is then there or `undefined`, asked anew
   * each cook; no graphics card is never an error. The node counts as a function
   * of its inputs, so both ways must give the same result, near enough.
   */
  readonly optionalCapabilities?: readonly "gpu"[];
  /**
   * GPU limits this node cannot run without, by WebGPU name, for a node that
   * declares `gpu`: `{ maxStorageBufferBindingSize: 512 * 2 ** 20 }`. The host
   * already asks for everything the adapter allows; this makes a GPU that
   * allows less fail before the cook, naming the limit, instead of with a
   * validation error from inside it. `max*` limits are minimums to reach,
   * `min*Alignment` ones maximums. Read `context.capabilities.gpu.limits` for
   * what the device actually gives.
   */
  readonly gpuLimits?: Readonly<Record<string, number>>;
  /**
   * `live` marks a node that reads data from outside the graph — an archive,
   * a CLI, a cache, body data, the filesystem or a network. `cascade export`
   * never ships one: the author freezes it into a snapshot of chosen values or
   * the export fails. Server nodes and nodes declaring `files`, `python` or
   * `shell` are treated as live whether or not they say so.
   */
  readonly source?: "live";
  /**
   * This node's cook waits on the network, not the CPU (a hosted model call).
   * A headless run counts it against the I/O lane limit (default 8,
   * `CASCADE_IO_LANES`) instead of the CPU lane limit, so independent ioBound
   * nodes overlap even when the CPU limit is 1. It changes scheduling only:
   * start order, trace order and cache keys are the same.
   */
  readonly ioBound?: boolean;
  /**
   * Host features beyond `capabilities` that the node cannot run without.
   * `"webgl2"`: it draws with a WebGL2 context, which Studio and the exported
   * editor have and a headless `cascade run` does not (yet). `check` and the
   * start of `run` refuse such a graph in milliseconds instead of cooking its
   * upstream nodes first.
   */
  readonly requires?: readonly "webgl2"[];
  /**
   * Environment variables (or the project's `.env`, or the shared commons
   * `.env`) a paid or keyed node needs. Each entry names one variable, or
   * alternatives joined with `|` (`"GOOGLE_API_KEY|GEMINI_API_KEY"`: either
   * will do). `check` and the start of `run` refuse the graph when none of an
   * entry's names resolves, naming the node.
   */
  readonly keys?: readonly string[];
  readonly label?: string;
  /**
   * What the node does, in one or two plain sentences a person (or an agent
   * choosing between nodes) reads: the operation, not the implementation. Every
   * library node has one; `cascade help node` prints it and `--search` matches it.
   */
  readonly description?: string;
  /** One line on why existing nodes don't do, written when the node was made. */
  readonly why?: string;
  /** What the node is for: one of `NODE_CATEGORIES`. Every library node has one. */
  readonly category?: NodeCategory;
  /**
   * Extra search words, lower case, one idea each (`["blur", "soften"]`): what
   * someone might type that the name, label and description do not say.
   */
  readonly tags?: readonly string[];
  /**
   * Older module ids this node replaces (a rename or a fold). A graph naming
   * one still loads, with a `node/deprecated-alias` warning; the old id is
   * hidden from `help node` and this node lists it under "replaces".
   */
  readonly replaces?: readonly NodeReplacement[];
  /**
   * This module's version, a positive integer; 1 when left out. A graph pins
   * it as `project.<name>@<version>`; a bare `project.<name>` is always the
   * current version. Older versions live frozen in `nodes/<name>@<N>/`.
   */
  readonly version?: number;
  readonly icon?: string;
  /** The outline Studio draws the node with; the plain box when left out. */
  readonly shape?: NodeShape;
  readonly inputs?: Readonly<Record<string, InputDefinitionFor<E>>>;
  readonly outputs?: Readonly<Record<string, OutputDefinitionFor<E>>>;
  readonly props?: Readonly<Record<string, AnyPropDefinition>>;
}
export type NodeDefinition = {
  [E in RuntimeEnvironment]: NodeDefinitionForEnvironment<E>;
}[RuntimeEnvironment];
export interface TriggerEvent {
  readonly id: `${string}:${number}`;
  readonly runId: string;
  readonly sequence: number;
  readonly payload?: JsonValue;
  readonly source:
    | { readonly kind: "external" }
    | Readonly<{ nodeId: string; outputName: string }>;
}

type Entries<D, K extends "inputs" | "outputs" | "props"> =
  D extends Record<K, infer R> ? R : Record<never, never>;
/** The value a declared bundle field holds. */
type BundleFieldValue<F> = F extends CascadeType
  ? ValueForType<F>
  : F extends { readonly type: infer T extends CascadeType }
    ? ValueForType<T>
    : unknown;
/** A bundle output's value, typed from its declared fields. Every field is
 *  optional: a producer may leave one unset, and a consumer then reads none. */
type BundleOutputValue<O> = O extends {
  readonly fields: infer F extends Readonly<Record<string, BundleFieldDefinition>>;
}
  ? { readonly [K in keyof F]?: BundleFieldValue<F[K]> }
  : Readonly<Record<string, unknown>>;
/** A bundle input's value: only the declared fields, when it declares any. */
type BundleInputValue<I> = I extends {
  readonly fields: readonly (infer K extends string)[];
}
  ? { readonly [P in K]?: unknown }
  : Readonly<Record<string, unknown>>;
type AlsoAcceptedValue<I> = I extends {
  readonly alsoAccepts: readonly (infer A extends AlsoAcceptedType)[];
}
  ? ValueForType<A>
  : never;
type InputValue<I> = I extends TriggerInputDefinition
  ? TriggerEvent | undefined
  : I extends DataInputDefinition<"bundle">
    ? I extends { readonly default: unknown }
      ? BundleInputValue<I>
      : BundleInputValue<I> | undefined
  : I extends DataInputDefinition<infer T>
    ? I extends { readonly variadic: true }
      ? readonly ValueForType<T>[]
      : "default" extends keyof I
        ? ValueForType<T> | AlsoAcceptedValue<I>
        : ValueForType<T> | AlsoAcceptedValue<I> | undefined
    : never;
type OutputValue<O> = O extends TriggerOutputDefinition
  ? { trigger(payload?: JsonValue): void }
  : O extends DataOutputDefinition<"bundle">
    ? { set(value: BundleOutputValue<O>): void }
  : O extends DataOutputDefinition<infer T>
    ? { set(value: ValueForType<T>): void }
    : never;
export type DeclaredCapabilities<D extends NodeDefinition> = Readonly<
  Pick<
    CapabilityMap,
    D["capabilities"] extends readonly NodeCapabilityName[]
      ? D["capabilities"][number]
      : never
  >
> &
  Readonly<
    Partial<
      Pick<
        CapabilityMap,
        D["optionalCapabilities"] extends readonly NodeCapabilityName[]
          ? D["optionalCapabilities"][number]
          : never
      >
    >
  >;
export interface NodeExecutionContext<D extends NodeDefinition> {
  /**
   * This node instance's id, stable for the life of the graph.
   *
   * It exists for one reason: naming a scratch file so that two instances of
   * the same module do not overwrite each other. `field-logo` runs one module
   * three times at three sizes, and `cloud-plots` runs `height-field` twice
   * with opposite mode toggles — a literal path silently loses one of each
   * pair. Pass it to `cachePath(context.nodeId, '.png')` and nothing else.
   *
   * An id is deliberately all a node gets. It names a namespace, not a
   * position: there is no way to reach a parent, a sibling or the graph
   * through it, which is what keeps a definition-v1 node a pure function of
   * its own inputs. Do not parse it.
   */
  readonly nodeId: string;
  /**
   * The graph file this run came from (absolute), when the host knows it:
   * `cascade run|render|cook` always do, Studio does not yet. It exists so a
   * node that keeps an expensive result can put it beside the graph, in
   * `<graph>.cache/<node-id>/`, where `cascade cache ls|clear` finds it.
   */
  readonly graphFile?: string;
  readonly inputs: Readonly<{
    [K in keyof Entries<D, "inputs">]: InputValue<Entries<D, "inputs">[K]>;
  }>;
  readonly outputs: Readonly<{
    [K in keyof Entries<D, "outputs">]: OutputValue<Entries<D, "outputs">[K]>;
  }>;
  readonly props: Readonly<{
    [K in keyof Entries<D, "props">]: Entries<
      D,
      "props"
    >[K] extends PropDefinition<infer T>
      ? ValueForType<T>
      : never;
  }>;
  readonly capabilities: DeclaredCapabilities<D>;
  readonly signal: CascadeAbortSignal;
  readonly progress: ProgressReporter;
  /**
   * Says that this cook's outputs are not what its cache key says they are, so
   * neither they nor anything made from them is stored. For a node with an
   * optional gpu whose graphics card failed it, and which drew without one. A
   * host with no cache leaves it out.
   */
  readonly doNotCache?: () => void;
  /**
   * Says, in words for the user, that the result is not all that was asked for.
   * The run goes on, and says it once for each node and message. It is kept with
   * the result, so a cached one says it too. Leave out what changes from frame
   * to frame. A host that cannot pass it on leaves it out.
   */
  readonly warn?: (message: string) => void;
  /**
   * This node's seed, derived from the graph's `seed` and the node id
   * (`nodeSeed` in `@cascade/runtime`). Every host computes it the same way,
   * so a seeded node draws the same thing headless and in Studio. Pass it on
   * to anything random, including a Python stage's args.
   */
  readonly seed: number;
  /**
   * A stream of floats in [0, 1) seeded with `seed`, starting afresh at every
   * cook. Use it instead of `Math.random`, which no host can reproduce.
   */
  readonly random: () => number;
  /**
   * Only on a `foreach` container: runs the container's contents once for each
   * item and resolves with one result per item, by index. The host gives each
   * pass only that item (through the piece node), so a pass cannot read another
   * pass's result. A pass whose Output has no value is an error naming the
   * piece, so `null` is the way to say "no result" and drops the piece. A
   * cancelled run may resolve with fewer results, and the node must not commit
   * them.
   */
  readonly each?: (items: readonly unknown[]) => Promise<readonly unknown[]>;
}
export type NodeExecute<D extends NodeDefinition = NodeDefinition> = (
  context: NodeExecutionContext<D>,
) => void | Promise<void>;
