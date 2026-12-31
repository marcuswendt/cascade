import type { NodeDefinition } from "@cascade/contracts";

/**
 * The nodes that choose and edit parts of a geometry. Apart from
 * `definitions.ts` for the same reason as `solidDefinitions.ts`: first paint.
 */

const geometry = { geometry: { kind: "data", type: "geometry" } } as const;
const classes = [
  { value: "point", label: "Point" },
  { value: "vertex", label: "Vertex" },
  { value: "primitive", label: "Primitive" },
  { value: "detail", label: "Detail" },
] as const;

export const groupDefinition = {
  apiVersion: 1,
  label: "Group",
  description: "Name a set of points or primitives, chosen by pattern, attribute value, bounding box or direction. An element must pass every test that is on.",
  category: "adjust",
  tags: ["select", "selection", "subset", "pattern", "bounding", "normal", "3d", "geometry"],
  icon: "Group",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry" },
    size: { kind: "data", type: "vec3", default: [1, 1, 1], description: "Size of the bounding box." },
    center: { kind: "data", type: "vec3", default: [0, 0, 0], description: "Centre of the bounding box." },
    direction: { kind: "data", type: "vec3", default: [0, 1, 0], description: "The way the wanted elements face; any length above zero." },
    spreadAngle: { kind: "data", type: "float", default: 45, min: 0, max: 180, description: "Degrees a normal may lean from Direction." },
  },
  outputs: geometry,
  props: {
    groupName: { type: "string", default: "group1", label: "Group Name", description: "Letters, digits and _, not starting with a digit." },
    groupType: {
      type: "string",
      default: "primitive",
      label: "Group Type",
      control: "select",
      options: [{ value: "primitive", label: "Primitives" }, { value: "point", label: "Points" }],
      description: "What the group holds.",
    },
    initialMerge: {
      type: "string",
      default: "replace",
      label: "Initial Merge",
      control: "select",
      options: [
        { value: "replace", label: "Replace Existing" },
        { value: "union", label: "Union With Existing" },
        { value: "intersect", label: "Intersect With Existing" },
        { value: "subtract", label: "Subtract From Existing" },
      ],
      description: "How the result joins a group of the same name and type. A group that is not there counts as empty.",
    },
    baseGroup: { type: "string", default: "", label: "Base Group", description: "Which elements to start from; empty is all. Group names (leaf*), numbers (0-9, 0-100:2) or attributes (@name=leaf*, @P.y>0), separated by spaces. ! adds the rest, ^ removes, & keeps only." },
    bounding: { type: "bool", default: false, label: "Keep in Bounding Box", description: "Keep only elements inside the box of Size and Center, its surface included." },
    includePartial: { type: "bool", default: false, label: "Include Partially Contained", description: "Count a primitive as inside when any of its points is, not all of them." },
    normals: { type: "bool", default: false, label: "Keep by Normals", description: "Keep only elements facing Direction. Points use N, or the average of their faces without one; curves and loose points face nowhere." },
    opposite: { type: "bool", default: false, label: "Include Opposite Direction", description: "Also keep elements facing the other way." },
  },
} as const satisfies NodeDefinition;

export const deleteDefinition = {
  apiVersion: 1,
  label: "Delete",
  description: "Remove a group of points or primitives, or everything but the group.",
  category: "adjust",
  tags: ["blast", "remove", "isolate", "group", "cull", "3d", "geometry"],
  icon: "Trash2",
  runsOn: "portable",
  inputs: geometry,
  outputs: { geometry: { kind: "data", type: "geometry", description: "What is left, in its old order, with its attributes and groups. N is not recomputed." } },
  props: {
    group: { type: "string", default: "", label: "Group", description: "Group names or any pattern the Group node's Base Group takes. Empty deletes nothing." },
    groupType: {
      type: "string",
      default: "guess",
      label: "Group Type",
      control: "select",
      options: [{ value: "guess", label: "Guess from Group" }, { value: "primitive", label: "Primitives" }, { value: "point", label: "Points" }],
      description: "What the group holds. Deleting a point deletes every primitive that uses it.",
    },
    deleteNonSelected: { type: "bool", default: false, label: "Delete Non Selected", description: "Keep the group and delete the rest." },
    keepPoints: { type: "bool", default: false, label: "Keep Points", description: "Leave the points that only deleted primitives used." },
    deleteUnusedGroups: { type: "bool", default: false, label: "Delete Unused Groups", description: "Remove groups left with no members." },
  },
} as const satisfies NodeDefinition;

export const attributeDefinition = {
  apiVersion: 1,
  label: "Attribute",
  description: "Create or change an attribute on points, vertices, primitives or the whole geometry, from a value, noise or an expression.",
  category: "adjust",
  tags: ["attribcreate", "wrangle", "noise", "expression", "colour", "pscale", "3d", "geometry", "vary", "size", "per point"],
  icon: "Tag",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry" },
    value: { kind: "data", type: "float", default: 0, description: "The number to set when Type is Float or Integer. An expression reads it as value." },
    vector: { kind: "data", type: "vec4", default: [0, 0, 0, 0], description: "The numbers to set when Type is a vector; a shorter one takes the first two or three. An expression reads it as vector." },
    elementSize: { kind: "data", type: "vec3", default: [1, 1, 1], description: "Size of the largest noise features on each axis." },
    offset: { kind: "data", type: "vec3", default: [0, 0, 0], description: "Moves the noise; animate it to make the noise drift." },
    amplitude: { kind: "data", type: "float", default: 1, description: "The noise runs from 0 to this." },
  },
  outputs: geometry,
  props: {
    attributeName: { type: "string", default: "attribute1", label: "Name", description: "Letters, digits and _, not starting with a digit. Cd is colour, pscale is size, N is the normal, P is position." },
    attributeClass: { type: "string", default: "point", label: "Class", control: "select", options: classes, description: "What carries the attribute. Detail is one value for the whole geometry." },
    attributeType: {
      type: "string",
      default: "float",
      label: "Type",
      control: "select",
      options: [
        { value: "float", label: "Float" },
        { value: "integer", label: "Integer" },
        { value: "vector2", label: "Vector 2" },
        { value: "vector", label: "Vector" },
        { value: "vector4", label: "Vector 4" },
        { value: "string", label: "String" },
      ],
      description: "Integer drops the fraction.",
    },
    setBy: {
      type: "string",
      default: "value",
      label: "Set By",
      control: "select",
      options: [{ value: "value", label: "Value" }, { value: "noise", label: "Noise" }, { value: "expression", label: "Expression" }],
      description: "Where each element's value comes from. Noise reads the position.",
    },
    text: { type: "string", default: "", label: "String", description: "The text to set when Type is String and Set By is Value." },
    expression: { type: "string", default: "value", label: "Expression", control: "textarea", description: "Evaluated for each element: @name and @P.y read attributes, @elemnum and @numelem count. A vector takes one number or a list, [@P.x, 0, 1]. For time, wire it to Value." },
    operation: {
      type: "string",
      default: "set",
      label: "Operation",
      control: "select",
      options: [{ value: "set", label: "Set" }, { value: "add", label: "Add" }, { value: "multiply", label: "Multiply" }],
      description: "How the result joins the value already there.",
    },
    group: { type: "string", default: "", label: "Group", description: "Change only these elements; empty is all. Takes any pattern the Group node's Base Group takes. Vertices are chosen by their primitive." },
    centered: { type: "bool", default: false, label: "Center Noise", description: "Run from minus Amplitude to Amplitude." },
    octaves: { type: "int", default: 1, min: 1, max: 16, label: "Octaves", description: "Layers of noise, each half the size of the last." },
    roughness: { type: "float", default: 0.5, min: 0, max: 1, label: "Roughness", description: "Strength of each layer against the last." },
    seed: { type: "int", default: 0, label: "Seed", description: "Another number gives another noise." },
  },
} as const satisfies NodeDefinition;

export const materialDefinition = {
  apiVersion: 1,
  label: "Material",
  description: "Set what faces are made of: matte, shiny, metal or glowing. Seen under a scene's lights, drawn on a graphics card.",
  category: "adjust",
  tags: ["shader", "roughness", "metallic", "emission", "colour", "3d", "geometry"],
  icon: "Palette",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry" },
    baseColor: { kind: "data", type: "color", default: [0.72, 0.72, 0.74, 1], description: "Written to Cd when Set Base Color is on." },
    roughness: { kind: "data", type: "float", default: 1, min: 0, max: 1, description: "1 is matte, near 0 a small sharp highlight. Written to rough." },
    metallic: { kind: "data", type: "float", default: 0, min: 0, max: 1, description: "1 is metal: highlights take the base colour." },
    emission: { kind: "data", type: "color", default: [0, 0, 0, 1], description: "The colour faces give off. Written to Ce." },
  },
  outputs: geometry,
  props: {
    group: { type: "string", default: "", label: "Group", description: "Primitives to change; empty is all. Takes any pattern the Group node's Base Group takes. A packed shape's own material wins." },
    setColor: { type: "bool", default: false, label: "Set Base Color", description: "Off keeps the colours the geometry has." },
  },
} as const satisfies NodeDefinition;

export const attributePromoteDefinition = {
  apiVersion: 1,
  label: "Attribute Promote",
  description: "Move attributes between points, vertices, primitives and the whole geometry.",
  category: "adjust",
  tags: ["attribpromote", "average", "convert", "class", "detail", "3d", "geometry"],
  icon: "ArrowUp",
  runsOn: "portable",
  inputs: geometry,
  outputs: geometry,
  props: {
    attributes: { type: "string", default: "", label: "Original Name", description: "One or more names, separated by spaces. * and ? match, ^ takes out. P only when named outright." },
    originalClass: { type: "string", default: "point", label: "Original Class", control: "select", options: classes, description: "Where the attribute is now." },
    newClass: { type: "string", default: "primitive", label: "New Class", control: "select", options: classes, description: "Where it goes." },
    method: {
      type: "string",
      default: "mean",
      label: "Promotion Method",
      control: "select",
      options: [
        { value: "mean", label: "Average" },
        { value: "median", label: "Median" },
        { value: "mode", label: "Mode" },
        { value: "min", label: "Minimum" },
        { value: "max", label: "Maximum" },
        { value: "sum", label: "Sum" },
        { value: "first", label: "First Match" },
        { value: "last", label: "Last Match" },
      ],
      description: "How several values become one. Text takes Mode, First Match or Last Match.",
    },
    newName: { type: "string", default: "", label: "New Name", description: "Empty keeps the name. Only for a single attribute." },
    deleteOriginal: { type: "bool", default: true, label: "Delete Original", description: "Remove the attribute from the original class. Point P always stays." },
  },
} as const satisfies NodeDefinition;

export const attributeTransferDefinition = {
  apiVersion: 1,
  label: "Attribute Transfer",
  description: "Copy attributes from the nearest points or primitives of another geometry.",
  category: "adjust",
  tags: ["attribtransfer", "nearest", "proximity", "falloff", "copy", "3d", "geometry"],
  icon: "ArrowRightLeft",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry", description: "Receives the attributes." },
    source: { kind: "data", type: "geometry", description: "Gives the attributes." },
    distance: { kind: "data", type: "float", default: 1, min: 0, description: "How far an attribute reaches when Limit Distance is on." },
    blendWidth: { kind: "data", type: "float", default: 0, min: 0, description: "Past Distance, fade back over this width to the value already there, or to zero without one." },
  },
  outputs: geometry,
  props: {
    attributes: { type: "string", default: "*", label: "Attributes", description: "Names separated by spaces. * and ? match, ^ takes out. P only when named outright." },
    attributeClass: { type: "string", default: "point", label: "Class", control: "select", options: classes.filter(({ value }) => value === "point" || value === "primitive"), description: "Points match by position, primitives by centre." },
    group: { type: "string", default: "", label: "Group", description: "Which elements receive; empty is all. Takes any pattern the Group node's Base Group takes." },
    sourceGroup: { type: "string", default: "", label: "Source Group", description: "Which elements of the source give; empty is all." },
    limitDistance: { type: "bool", default: false, label: "Limit Distance", description: "Leave elements further than Distance from the source as they were." },
    samples: { type: "int", default: 1, min: 1, label: "Max Sample Count", description: "Average this many nearest elements, nearer ones counting more. Text and whole numbers always come from the nearest." },
  },
} as const satisfies NodeDefinition;

export const resampleDefinition = {
  apiVersion: 1,
  label: "Resample",
  description: "Rebuild lines and curves as polylines with evenly spaced points.",
  category: "adjust",
  tags: ["curve", "polyline", "bezier", "subdivide", "even", "spacing", "geometry", "evenly spaced"],
  icon: "Spline",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry" },
    length: { kind: "data", type: "float", default: 0.1, min: 0, description: "Segment length when Method is Length, above zero; adjusted so that whole segments fit." },
    segments: { kind: "data", type: "int", default: 10, min: 1, description: "Segments per primitive, or per edge, when Method is Segments. A closed primitive gets at least three." },
  },
  outputs: { geometry: { kind: "data", type: "geometry", description: "Polylines with their attributes blended and groups kept. Each has its own points; loose points stay." } },
  props: {
    method: {
      type: "string",
      default: "length",
      label: "Method",
      control: "select",
      options: [{ value: "length", label: "Length" }, { value: "segments", label: "Segments" }],
      description: "Space points by segment length, or make a number of segments.",
    },
    byEdge: { type: "bool", default: false, label: "Resample by Polygon Edge", description: "Divide each edge on its own, so that corners stay." },
    group: { type: "string", default: "", label: "Group", description: "Primitives to resample; empty is all. Takes any pattern the Group node's Base Group takes." },
    curveU: { type: "string", default: "", label: "Curve U Attribute", description: "Name of a point attribute to receive how far along its curve each point is, 0 to 1. Empty writes none." },
  },
} as const satisfies NodeDefinition;

export const fuseDefinition = {
  apiVersion: 1,
  label: "Fuse",
  description: "Merge points that lie within a distance of each other into one. The lowest-numbered point of each cluster stays, with its own position and attributes.",
  category: "adjust",
  tags: ["weld", "merge", "duplicate", "distance", "snap", "3d", "geometry"],
  icon: "Merge",
  runsOn: "portable",
  inputs: geometry,
  outputs: geometry,
  props: {
    distance: { type: "float", default: 0.001, min: 0, label: "Distance", description: "Points at most this far apart merge. Zero merges exact duplicates only." },
    group: { type: "string", default: "", label: "Group", description: "Points allowed to merge; empty is all. Takes any pattern the Group node's Base Group takes." },
  },
} as const satisfies NodeDefinition;

export const cleanDefinition = {
  apiVersion: 1,
  label: "Clean",
  description: "Remove points nothing uses, and corners and polygons that have no length or area.",
  category: "adjust",
  tags: ["cleanup", "degenerate", "unused", "loose", "remove", "3d", "geometry", "tidy", "repair"],
  icon: "Eraser",
  runsOn: "portable",
  inputs: geometry,
  outputs: geometry,
  props: {
    unusedPoints: { type: "bool", default: true, label: "Remove Unused Points", description: "Remove points that no primitive uses, loose points included." },
    degenerate: { type: "bool", default: true, label: "Remove Degenerate", description: "Remove a corner that repeats the one before it, and a polygon left with fewer than two points, or three when closed. Curves are left alone." },
  },
} as const satisfies NodeDefinition;

export const fillHolesDefinition = {
  apiVersion: 1,
  label: "Fill Holes",
  description: "Close each hole in a surface of closed polygons with one polygon. Holes are found from the edges that only one polygon uses.",
  category: "adjust",
  tags: ["cap", "close", "boundary", "open", "edge", "3d", "geometry"],
  icon: "CircleDashed",
  runsOn: "portable",
  inputs: geometry,
  outputs: geometry,
  props: {
    maxSides: { type: "int", default: 0, min: 0, label: "Max Sides", description: "Holes with more edges than this stay open; zero fills every hole." },
  },
} as const satisfies NodeDefinition;

export const connectivityDefinition = {
  apiVersion: 1,
  label: "Connectivity",
  description: "Number each connected piece of polygons, so that a later node can select or delete one piece at a time.",
  category: "adjust",
  tags: ["piece", "island", "component", "split", "class", "3d", "geometry"],
  icon: "Network",
  runsOn: "portable",
  inputs: geometry,
  outputs: geometry,
  props: {
    attributeName: { type: "string", default: "class", label: "Name", description: "Letters, digits and _, not starting with a digit. Each polygon gets its piece number, from 0." },
    by: {
      type: "string",
      default: "point",
      label: "Connected By",
      control: "select",
      options: [{ value: "point", label: "Shared Points" }, { value: "edge", label: "Shared Edges" }],
      description: "Polygons are one piece when they share a point, or only when they share an edge.",
    },
  },
} as const satisfies NodeDefinition;

export const measureDefinition = {
  apiVersion: 1,
  label: "Measure",
  description: "Write the size of each polygon as an attribute: its area and perimeter, and the volume of a closed surface.",
  category: "adjust",
  tags: ["area", "perimeter", "volume", "size", "length", "3d", "geometry"],
  icon: "Ruler",
  runsOn: "portable",
  inputs: geometry,
  outputs: geometry,
  props: {
    area: { type: "bool", default: true, label: "Area", description: "Primitive attribute area: the area of each closed polygon; open ones get zero." },
    perimeter: { type: "bool", default: false, label: "Perimeter", description: "Primitive attribute perimeter, including the closing edge of a closed polygon." },
    volume: { type: "bool", default: false, label: "Volume", description: "Detail attribute volume of the closed polygons, positive when they face outward. Needs 3D positions; 2D gets zero." },
  },
} as const satisfies NodeDefinition;

/**
 * `cascade.geo.ForEach`: a box whose contents run once per piece of its input.
 * `cascade.geo.Piece` inside it gives the piece, and the Output at index 0 takes
 * the piece's result. The input is split once and the results are merged once.
 *
 * Pieces are independent: none can read another's result, and nothing carries
 * over. For state that carries from one pass to the next, use
 * `cascade.core.Feedback`.
 *
 * ## How the input splits
 *
 * - Pieces are numbered by first appearance, over primitives first and then
 *   points no primitive uses. Results merge in that order, so when pieces
 *   interleave in the input, elements come back in a different order.
 * - A point two pieces share is copied into both and comes back twice. Fuse
 *   joins the copies again.
 * - `connected`: curves count too, and each loose point is a piece of its own.
 * - `primitive`: loose points belong to no piece and are left out.
 * - `attribute`: read from primitives, or from points when no primitive
 *   attribute has the name, even if the geometry has no primitives.
 *   - By a primitive attribute, loose points have no value and are left out.
 *   - By a point attribute, a primitive goes with its first point's value and a
 *     loose point with its own. Primitives without corners form one piece.
 *   - A name neither level has is an error, except on empty geometry.
 *
 * ## Results
 *
 * An empty or null result drops the piece. With no pieces, or none left, the
 * output is empty but keeps the input's attributes, groups and detail.
 *
 * ## Random numbers repeat
 *
 * A node inside has one seed, whatever the piece: a Seed setting is the same
 * every time, and the seed the runtime gives a node comes from the node's id. So
 * a Scatter repeats its pattern in every piece; wire Piece's `index` into its
 * `seed` to change that. Mountain reads one noise by position, so its pieces
 * match only where they overlap; drive its `offset` from `index` to part them.
 */
export const forEachDefinition = {
  apiVersion: 1,
  label: "For Each",
  description: "Run the nodes inside once per piece of a geometry, then merge the results in piece order. Inside, Piece gives the piece and Output takes its result; an empty result drops the piece. Pieces cannot read each other. Seeds are the same for every piece: wire Piece's index into a seed to vary them.",
  category: "adjust",
  tags: ["loop", "iterate", "piece", "island", "container", "3d", "geometry"],
  icon: "Repeat",
  runsOn: "portable",
  container: "foreach",
  inputs: { geometry: { kind: "data", type: "geometry", description: "Split once, into pieces numbered by first appearance: primitives first, then loose points (points no primitive uses)." } },
  outputs: { geometry: { kind: "data", type: "geometry", description: "The results in piece order, which can reorder elements. A point two pieces share comes back twice; Fuse joins them. With no pieces left, empty with the input's attributes." } },
  props: {
    pieces: {
      type: "string",
      default: "connected",
      label: "Pieces",
      control: "select",
      options: [{ value: "connected", label: "Connected Parts" }, { value: "attribute", label: "Attribute Values" }, { value: "primitive", label: "Each Primitive" }],
      description: "What one piece is. Each loose point is its own connected part; Each Primitive leaves loose points out.",
    },
    attributeName: { type: "string", default: "", label: "Attribute", description: "For Attribute Values: elements with the same value are one piece. Primitives are read first, and loose points are then left out. Otherwise points: a primitive goes with its first point's value." },
    by: {
      type: "string",
      default: "point",
      label: "Connected By",
      control: "select",
      options: [{ value: "point", label: "Shared Points" }, { value: "edge", label: "Shared Edges" }],
      description: "For Connected Parts: primitives are one piece when they share a point, or only when they share an edge.",
    },
  },
} as const satisfies NodeDefinition;

/**
 * `cascade.geo.Piece`: the piece the nearest For Each box around it is running.
 *
 * Inside a box the runtime supplies all three outputs, the way it does for
 * `cascade.core.Previous` in a Feedback, and the input is not read. Outside one,
 * the input passes through as piece 0 of 1, so a node dragged out still shows
 * something.
 */
export const pieceDefinition = {
  apiVersion: 1,
  label: "Piece",
  description: "The piece the For Each box around it is running, with its index and how many there are.",
  category: "adjust",
  tags: ["for each", "loop", "index", "count", "3d", "geometry"],
  icon: "Repeat",
  runsOn: "portable",
  inputs: { geometry: { kind: "data", type: "geometry", description: "Used only outside a For Each box: passed through as piece 0 of 1." } },
  outputs: {
    geometry: { kind: "data", type: "geometry", description: "The piece, with the attributes, groups and detail of the whole." },
    index: { kind: "data", type: "int", description: "Piece number, from 0. Wire it into a seed so that each piece gets its own random numbers." },
    count: { kind: "data", type: "int", description: "How many pieces there are." },
  },
  props: {},
} as const satisfies NodeDefinition;

/**
 * `cascade.geo.Loop`: starts an open-canvas block. Its `loop` output passes the
 * geometry on; the block's Loop End is wired from it, which pairs them.
 */
export const loopDefinition = {
  apiVersion: 1,
  label: "Loop",
  description: "Starts a block: the nodes from here to its Loop End run once per piece of the geometry, or in passes. Wire its loop output into the Loop End's loop input. Nodes after the block take their wires from the Loop End, never from inside.",
  category: "adjust",
  tags: ["loop", "block", "iterate", "for each", "3d", "geometry"],
  icon: "Repeat",
  runsOn: "portable",
  inputs: { geometry: { kind: "data", type: "geometry", description: "The geometry the block splits (pieces) or starts from (passes)." } },
  outputs: { loop: { kind: "data", type: "geometry", description: "The geometry, passed on to the block." } },
  props: {},
} as const satisfies NodeDefinition;

/**
 * `cascade.geo.LoopPiece`: the piece its block is running, or in Feedback mode
 * the last pass's result. Outside a block the `loop` input passes through as
 * piece 0 of 1.
 */
export const loopPieceDefinition = {
  apiVersion: 1,
  label: "Loop Piece",
  description: "The piece its own Loop is running, with its index and count, also when read inside a loop nested in the block. In Feedback mode: the last pass's result, the pass number and the pass count. The first pass gets the Loop's geometry.",
  category: "adjust",
  tags: ["loop", "block", "piece", "index", "count", "3d", "geometry"],
  icon: "Repeat",
  runsOn: "portable",
  inputs: { loop: { kind: "data", type: "geometry", description: "Wire from the Loop. Used only outside a block: passed through as piece 0 of 1." } },
  outputs: {
    geometry: { kind: "data", type: "geometry", description: "The piece, or the last pass's result." },
    index: { kind: "data", type: "int", description: "Piece number, or pass number, from 0." },
    count: { kind: "data", type: "int", description: "How many pieces, or passes, there are." },
  },
  props: {},
} as const satisfies NodeDefinition;

/**
 * `cascade.geo.LoopEnd`: ends a block. Pieces mode splits the Loop's geometry
 * and merges the results; Feedback mode runs the block `passes` times in order.
 * The piece settings do nothing in Feedback mode. It has no `history` output,
 * unlike `cascade.core.Feedback`: a graph that needs earlier passes uses the box.
 */
export const loopEndDefinition = {
  apiVersion: 1,
  label: "Loop End",
  description: "Ends a block. Pieces: runs the body once per piece of the Loop's geometry and merges the results. Feedback: runs the body the set number of passes, each from the last, and keeps only the final result; for a history of passes use a Feedback box. Piece settings apply only to Pieces.",
  category: "adjust",
  tags: ["loop", "block", "end", "feedback", "for each", "3d", "geometry"],
  icon: "Repeat",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry", description: "The body's result: one piece's, or one pass's." },
    loop: { kind: "data", type: "geometry", description: "Wire from the Loop. It pairs the two and gives the geometry to split or start from." },
    passes: { kind: "data", type: "int", default: 1, min: 0, description: "Feedback mode: how many passes to run. 0 gives the Loop's geometry unchanged. Wire it from outside the block, a Time node for example." },
  },
  outputs: { geometry: { kind: "data", type: "geometry", description: "All the pieces merged in piece order, or the last pass's result." } },
  props: {
    mode: {
      type: "string",
      default: "pieces",
      label: "Mode",
      control: "select",
      options: [{ value: "pieces", label: "Pieces" }, { value: "feedback", label: "Feedback" }],
      description: "Pieces: one run per piece. Feedback: passes in order; the piece settings are not used.",
    },
    pieces: {
      type: "string",
      default: "connected",
      label: "Pieces",
      control: "select",
      options: [{ value: "connected", label: "Connected Parts" }, { value: "attribute", label: "Attribute Values" }, { value: "primitive", label: "Each Primitive" }],
      description: "Pieces mode: what one piece is. Each Primitive leaves loose points out.",
    },
    attributeName: { type: "string", default: "", label: "Attribute", description: "Pieces mode, Attribute Values: elements with the same value are one piece." },
    by: {
      type: "string",
      default: "point",
      label: "Connected By",
      control: "select",
      options: [{ value: "point", label: "Shared Points" }, { value: "edge", label: "Shared Edges" }],
      description: "Pieces mode, Connected Parts: pieces join at shared points, or only at shared edges.",
    },
  },
} as const satisfies NodeDefinition;

export const controlNodeDefinitions = Object.freeze([
  ["cascade.geo.Group", groupDefinition],
  ["cascade.geo.Delete", deleteDefinition],
  ["cascade.geo.Attribute", attributeDefinition],
  ["cascade.geo.Material", materialDefinition],
  ["cascade.geo.AttributePromote", attributePromoteDefinition],
  ["cascade.geo.AttributeTransfer", attributeTransferDefinition],
  ["cascade.geo.Resample", resampleDefinition],
  ["cascade.geo.Fuse", fuseDefinition],
  ["cascade.geo.Clean", cleanDefinition],
  ["cascade.geo.FillHoles", fillHolesDefinition],
  ["cascade.geo.Connectivity", connectivityDefinition],
  ["cascade.geo.Measure", measureDefinition],
  ["cascade.geo.ForEach", forEachDefinition],
  ["cascade.geo.Piece", pieceDefinition],
  ["cascade.geo.Loop", loopDefinition],
  ["cascade.geo.LoopPiece", loopPieceDefinition],
  ["cascade.geo.LoopEnd", loopEndDefinition],
] as const);
