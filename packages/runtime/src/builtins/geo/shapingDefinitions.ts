import type { NodeDefinition } from "@cascade/contracts";

/**
 * The nodes that give a geometry a new shape. Apart from `definitions.ts` for
 * the same reason as `solidDefinitions.ts`: first paint.
 */

const geometry = { geometry: { kind: "data", type: "geometry" } } as const;
const vector = (value: readonly [number, number, number], description: string) =>
  ({ kind: "data", type: "vec3", default: value, description }) as const;
const plane = {
  origin: vector([0, 0, 0], "A place on the plane."),
  distance: { kind: "data", type: "float", default: 0, description: "Moves the plane along Direction." },
} as const;
const groupName = (label: string, description: string) =>
  ({ type: "string", default: "", label, description: `${description} Empty makes none.` }) as const;

export const polyExtrudeDefinition = {
  apiVersion: 1,
  label: "PolyExtrude",
  description: "Push polygons out along their normals and wall in the gap. A closed 2D outline becomes a solid.",
  category: "adjust",
  tags: ["extrude", "inset", "thicken", "shell", "outline", "3d", "geometry"],
  icon: "ArrowUpFromDot",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry" },
    distance: { kind: "data", type: "float", default: 1, description: "How far to push, measured square to each polygon; below zero pushes in. 2D outlines go towards +Z." },
    inset: { kind: "data", type: "float", default: 0, description: "Moves the front's outline inwards; below zero, outwards." },
    divisions: { kind: "data", type: "int", default: 1, min: 1, step: 1, description: "Rows of polygons along each side." },
  },
  outputs: { geometry: { kind: "data", type: "geometry", description: "The extruded polygons after the untouched ones. N is dropped; add a Normal node for a new one." } },
  props: {
    group: { type: "string", default: "", label: "Group", description: "Primitives to extrude; empty is all. Takes any pattern the Group node's Base Group takes." },
    divideInto: {
      type: "string",
      default: "individual",
      label: "Divide Into",
      control: "select",
      options: [{ value: "individual", label: "Individual Elements" }, { value: "connected", label: "Connected Components" }],
      description: "Extrude each polygon on its own, or polygons that share an edge as one piece.",
    },
    outputFront: { type: "bool", default: true, label: "Output Front", description: "Keep the polygons that were pushed." },
    outputBack: {
      type: "string",
      default: "auto",
      label: "Output Back",
      control: "select",
      options: [{ value: "auto", label: "When Separate" }, { value: "on", label: "On" }, { value: "off", label: "Off" }],
      description: "Keep a polygon where each one started. When Separate keeps it only for a piece that shares no edge with another polygon, so an outline becomes a solid and a face of a solid leaves no wall inside.",
    },
    outputSide: { type: "bool", default: true, label: "Output Side", description: "Make the walls between front and back." },
    frontGroup: groupName("Front Group", "Primitive group for the fronts."),
    backGroup: groupName("Back Group", "Primitive group for the backs."),
    sideGroup: groupName("Side Group", "Primitive group for the sides."),
  },
} as const satisfies NodeDefinition;

export const revolveDefinition = {
  apiVersion: 1,
  label: "Revolve",
  description: "Turn an outline about an axis into a surface, all the way round or along an arc. A closed solid while End Caps is on.",
  category: "adjust",
  tags: ["lathe", "spin", "turn", "vase", "profile", "3d", "geometry"],
  icon: "Rotate3d",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry", description: "Polygons or polylines, each on one side of the axis. Resample curves first." },
    origin: vector([0, 0, 0], "A place on the axis."),
    direction: vector([0, 1, 0], "The way the axis runs; any length above zero."),
    divisions: { kind: "data", type: "int", default: 24, min: 1, step: 1, description: "Faces around the circle or along the arc; at least 3 for a circle." },
    angles: { kind: "data", type: "vec2", default: [0, 360], description: "Degrees: where the arc starts and ends. A closed turn uses only the start." },
  },
  outputs: { geometry: { kind: "data", type: "geometry", description: "The surface, facing out. N is dropped; add a Normal node for a new one." } },
  props: {
    type: {
      type: "string",
      default: "closed",
      label: "Revolve Type",
      control: "select",
      options: [{ value: "closed", label: "Closed" }, { value: "arc", label: "Open Arc" }],
      description: "A full turn, or the arc between the two Angles.",
    },
    endCaps: { type: "bool", default: true, label: "End Caps", description: "Close what the turn leaves open: an open profile towards the axis, and both ends of an arc. Off leaves an open surface, which a boolean refuses." },
    reverse: { type: "bool", default: false, label: "Reverse", description: "Turn every face to look the other way." },
    capGroup: groupName("Cap Group", "Primitive group for the caps."),
  },
} as const satisfies NodeDefinition;

export const mirrorDefinition = {
  apiVersion: 1,
  label: "Mirror",
  description: "Reflect geometry in a plane and join it to the original along the seam.",
  category: "adjust",
  tags: ["reflect", "symmetry", "flip", "seam", "3d", "geometry"],
  icon: "FlipHorizontal2",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry" },
    ...plane,
    direction: vector([1, 0, 0], "The way the plane faces; any length above zero."),
  },
  outputs: geometry,
  props: {
    clip: { type: "bool", default: false, label: "Clip First", description: "Remove what is behind the plane before mirroring, so the result is symmetrical." },
    keepOriginal: { type: "bool", default: true, label: "Keep Original", description: "Return the original with its mirror image. Off returns the image alone." },
    consolidate: { type: "bool", default: true, label: "Consolidate Seam", description: "Join points on the plane with their images, and remove polygons that would become a wall inside." },
    tolerance: { type: "float", default: 0.001, min: 0, label: "Seam Tolerance", description: "How close to the plane a point counts as on it." },
    mirrorGroup: groupName("Mirror Group", "Primitive group for the image."),
  },
} as const satisfies NodeDefinition;

export const clipDefinition = {
  apiVersion: 1,
  label: "Clip",
  description: "Cut geometry with a plane and keep one side or both. Fill closes the cut, so a solid stays solid.",
  category: "adjust",
  tags: ["cut", "slice", "plane", "section", "split", "3d", "geometry"],
  icon: "Slice",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry" },
    ...plane,
    direction: vector([0, 1, 0], "The way the plane faces; any length above zero."),
  },
  outputs: geometry,
  props: {
    keep: {
      type: "string",
      default: "above",
      label: "Keep",
      control: "select",
      options: [{ value: "above", label: "Primitives Above the Plane" }, { value: "below", label: "Primitives Below the Plane" }, { value: "all", label: "All Primitives" }],
      description: "Above is the side Direction points to.",
    },
    fill: { type: "bool", default: false, label: "Fill", description: "Close the cut with new polygons. With all kept, each side is closed on its own." },
    tolerance: { type: "float", default: 0.001, min: 0, label: "Snapping Tolerance", description: "Points this close to the plane are moved onto it." },
    filledGroup: groupName("Filled Group", "Primitive group for the new polygons."),
    aboveGroup: groupName("Above Group", "Primitive group for the side above, when all is kept."),
    belowGroup: groupName("Below Group", "Primitive group for the side below, when all is kept."),
  },
} as const satisfies NodeDefinition;

export const sweepDefinition = {
  apiVersion: 1,
  label: "Sweep",
  description: "Run a cross section along curves: tubes, ribbons, rails and frames. A closed section makes a solid while End Caps is on.",
  category: "adjust",
  tags: ["polywire", "tube", "pipe", "rail", "ribbon", "path", "3d", "geometry", "thick line", "rope", "cable"],
  icon: "Spline",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry", description: "The curves: polylines or polygons. Resample beziers first. A point's pscale sizes the section there." },
    section: { kind: "data", type: "geometry", description: "Cross sections for Shape Cross Section, drawn in XY around the origin; +Y is up." },
    radius: { kind: "data", type: "float", default: 0.1, description: "Of the round tube; half the width of the ribbon." },
    columns: { kind: "data", type: "int", default: 8, min: 1, step: 1, description: "Faces around the round tube, at least 3, or across the ribbon." },
    scale: { kind: "data", type: "float", default: 1, description: "Size of every section." },
    roll: { kind: "data", type: "float", default: 0, description: "Degrees every section turns about the curve." },
    twist: { kind: "data", type: "float", default: 0, description: "Degrees added evenly from start to end. A closed curve needs a turn that brings the section back onto itself." },
    up: vector([0, 0, 0], "Where the section's +Y points at the start. Zero stands it square to the plane the curve bends in."),
  },
  outputs: { geometry: { kind: "data", type: "geometry", description: "The surface, with attributes from the curve and the section. N is dropped; add a Normal node for a new one." } },
  props: {
    shape: {
      type: "string",
      default: "round",
      label: "Shape",
      control: "select",
      options: [{ value: "section", label: "Cross Section" }, { value: "round", label: "Round Tube" }, { value: "ribbon", label: "Ribbon" }],
      description: "What runs along the curve. Cross Section uses the second input.",
    },
    stretch: { type: "bool", default: true, label: "Stretch Around Turns", description: "Widen sections in corners so the sides keep their thickness." },
    endCaps: { type: "bool", default: true, label: "End Caps", description: "Close both ends of an open curve." },
    reverse: { type: "bool", default: false, label: "Reverse", description: "Turn every face to look the other way." },
    capGroup: groupName("Cap Group", "Primitive group for the caps."),
  },
} as const satisfies NodeDefinition;

export const subdivideDefinition = {
  apiVersion: 1,
  label: "Subdivide",
  description: "Split every polygon into four or so and round the shape, or only add points. A solid stays solid.",
  category: "adjust",
  tags: ["smooth", "catmull-clark", "refine", "crease", "divide", "3d", "geometry"],
  icon: "Grid2x2",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry", description: "Polygons and polylines. Quads round best. Resample beziers first." },
    depth: { kind: "data", type: "int", default: 1, min: 0, max: 6, step: 1, description: "How many times to split. Each step makes four times as many polygons." },
    creaseWeight: { kind: "data", type: "float", default: 0, min: 0, description: "How many steps keep creased edges sharp. 0 rounds everything; the Depth keeps them sharp." },
  },
  outputs: { geometry: { kind: "data", type: "geometry", description: "The finer geometry. N is dropped; add a Normal node for a new one." } },
  props: {
    algorithm: {
      type: "string",
      default: "catmull-clark",
      label: "Algorithm",
      control: "select",
      options: [{ value: "catmull-clark", label: "Catmull-Clark" }, { value: "bilinear", label: "Bilinear" }],
      description: "Catmull-Clark rounds the shape. Bilinear keeps it and only adds points, for noise to move.",
    },
    creaseGroup: { type: "string", default: "", label: "Crease Points", description: "Crease an edge when both its ends are in this point group; empty is every edge. Takes any pattern the Group node's Base Group takes." },
  },
} as const satisfies NodeDefinition;

export const scatterDefinition = {
  apiVersion: 1,
  label: "Scatter",
  description: "Place points over a surface, evenly or at random, each with the surface's normal, ready for Copy to Points.",
  category: "adjust",
  tags: ["points", "distribute", "random", "blue noise", "surface", "3d", "geometry", "dots", "sprinkle", "spread", "stipple"],
  icon: "Sparkles",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry", description: "The surface. Only closed polygons get points." },
    count: { kind: "data", type: "int", default: 100, min: 0, step: 1, description: "How many points, when By is Count. More points leave the earlier ones in place." },
    density: { kind: "data", type: "float", default: 10, min: 0, description: "Points per unit of area, when By is Density." },
    seed: { kind: "data", type: "int", default: 0, step: 1, description: "Another number gives other places." },
  },
  outputs: { geometry: { kind: "data", type: "geometry", description: "Points only, with the attributes of the place each landed on and N square to the surface." } },
  props: {
    by: { type: "string", default: "count", label: "By", control: "select", options: [{ value: "count", label: "Count" }, { value: "density", label: "Density" }], description: "A fixed number of points, or one that follows the area." },
    even: { type: "bool", default: true, label: "Space Evenly", description: "Keep points apart. Off leaves the clumps and gaps of pure chance." },
    densityAttribute: { type: "string", default: "", label: "Density Attribute", description: "A point or primitive number that makes places denser; zero gets no points." },
    group: { type: "string", default: "", label: "Group", description: "Primitives to scatter on; empty is all. Takes any pattern the Group node's Base Group takes." },
  },
} as const satisfies NodeDefinition;

export const mountainDefinition = {
  apiVersion: 1,
  label: "Mountain",
  description: "Displace points by noise: terrain from a grid, rough or swelling surfaces. Subdivide first for finer detail.",
  category: "adjust",
  tags: ["noise", "displace", "terrain", "deform", "rough", "3d", "geometry", "landscape", "hills", "waves"],
  icon: "Mountain",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry", description: "Faces that do not share points come apart along their normals; Fuse them first." },
    amplitude: { kind: "data", type: "float", default: 0.5, description: "The furthest a point moves." },
    elementSize: vector([1, 1, 1], "Size of the largest noise features on each axis."),
    offset: vector([0, 0, 0], "Moves the noise; animate it to make the surface flow."),
    direction: vector([0, 1, 0], "The way points move when Along is Direction; any length above zero."),
  },
  outputs: { geometry: { kind: "data", type: "geometry", description: "The moved points. N is dropped; add a Normal node for a new one." } },
  props: {
    along: {
      type: "string",
      default: "normal",
      label: "Along",
      control: "select",
      options: [{ value: "normal", label: "Normal" }, { value: "direction", label: "Direction" }, { value: "all", label: "All Axes" }],
      description: "Normal uses the points' N, or the faces when there is none. All Axes moves each axis by its own noise.",
    },
    centered: { type: "bool", default: true, label: "Center Noise", description: "Move both ways. Off only pushes out." },
    octaves: { type: "int", default: 3, min: 1, max: 16, label: "Octaves", description: "Layers of noise, each half the size of the last." },
    roughness: { type: "float", default: 0.5, min: 0, max: 1, label: "Roughness", description: "Strength of each layer against the last." },
    seed: { type: "int", default: 0, label: "Seed", description: "Another number gives another noise." },
    group: { type: "string", default: "", label: "Group", description: "Points to move; empty is all. Takes any pattern the Group node's Base Group takes." },
  },
} as const satisfies NodeDefinition;

const region = {
  origin: vector([0, 0, 0], "Where the region starts when Region is Set by Hand."),
  direction: vector([0, 1, 0], "The way the region runs; any length above zero."),
  length: { kind: "data", type: "float", default: 1, description: "Length of the region when it is Set by Hand." },
} as const;
const regionProps = {
  region: {
    type: "string",
    default: "fit",
    label: "Region",
    control: "select",
    options: [{ value: "fit", label: "Fit to Geometry" }, { value: "set", label: "Set by Hand" }],
    description: "Fit runs through the middle of the points, from the first to the last along Direction. Set by Hand uses Origin and Length.",
  },
  limit: { type: "bool", default: true, label: "Limit to Region", description: "What lies past the end moves along with the end. Off, it keeps deforming." },
  both: { type: "bool", default: false, label: "Both Directions", description: "Also deform the other side of Origin, which otherwise stays." },
  group: { type: "string", default: "", label: "Group", description: "Points to move; empty is all. Takes any pattern the Group node's Base Group takes." },
} as const;
const deformed = { geometry: { kind: "data", type: "geometry", description: "The moved points. N is dropped; add a Normal node for a new one." } } as const;
const deformable = { kind: "data", type: "geometry", description: "Only points move, so give it enough of them along Direction: Subdivide a mesh or Resample a curve first." } as const;

export const bendDefinition = {
  apiVersion: 1,
  label: "Bend",
  description: "Bend geometry along an arc, keeping its length.",
  category: "adjust",
  tags: ["bend", "curl", "arc", "deform", "3d", "geometry"],
  icon: "Rainbow",
  runsOn: "portable",
  inputs: {
    geometry: deformable,
    angle: { kind: "data", type: "float", default: 90, description: "Degrees between the start of the region and its end; 360 closes a ring, below zero bends the other way." },
    ...region,
    up: vector([1, 0, 0], "The way it bends. Only the part square to Direction counts."),
  },
  outputs: deformed,
  props: regionProps,
} as const satisfies NodeDefinition;

export const twistDefinition = {
  apiVersion: 1,
  label: "Twist",
  description: "Turn geometry about an axis, more the further along it is.",
  category: "adjust",
  tags: ["twist", "spiral", "screw", "deform", "3d", "geometry"],
  icon: "Wind",
  runsOn: "portable",
  inputs: {
    geometry: deformable,
    angle: { kind: "data", type: "float", default: 90, description: "Degrees the end of the region turns against its start; may pass 360. Above zero is counterclockwise, seen from the end." },
    ...region,
  },
  outputs: deformed,
  props: regionProps,
} as const satisfies NodeDefinition;

export const taperDefinition = {
  apiVersion: 1,
  label: "Taper",
  description: "Narrow or widen geometry along an axis.",
  category: "adjust",
  tags: ["taper", "narrow", "flare", "cone", "deform", "3d", "geometry"],
  icon: "Telescope",
  runsOn: "portable",
  inputs: {
    geometry: deformable,
    scale: { kind: "data", type: "float", default: 0.5, min: 0, description: "Size at the end of the region against its start. At 0 the points meet in a tip; Fuse joins them." },
    ...region,
    up: vector([1, 0, 0], "The side that Across calls Up. Only the part square to Direction counts."),
  },
  outputs: deformed,
  props: {
    shape: {
      type: "string",
      default: "linear",
      label: "Shape",
      control: "select",
      options: [{ value: "linear", label: "Linear" }, { value: "smooth", label: "Smooth" }],
      description: "Linear is a straight slope. Smooth eases in and out, and stays even past the end.",
    },
    across: {
      type: "string",
      default: "both",
      label: "Across",
      control: "select",
      options: [{ value: "both", label: "Both Ways" }, { value: "up", label: "Along Up" }, { value: "side", label: "Square to Up" }],
      description: "Which way the size changes. One way alone makes a wedge.",
    },
    ...regionProps,
  },
} as const satisfies NodeDefinition;

export const rayDefinition = {
  apiVersion: 1,
  label: "Ray",
  description: "Project points onto the surface of another geometry: drape, shrink-wrap, or measure the way there.",
  category: "adjust",
  tags: ["project", "shrinkwrap", "drape", "snap", "distance", "3d", "geometry"],
  icon: "Radar",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry", description: "The points to project. One that misses stays where it was." },
    surface: { kind: "data", type: "geometry", description: "What they land on. Its faces count from both sides." },
    direction: vector([0, -1, 0], "The way rays go when Direction From is Vector; any length above zero."),
    maxDistance: { kind: "data", type: "float", default: 1, min: 0, description: "How far a point looks when Limit Distance is on." },
    scale: { kind: "data", type: "float", default: 1, description: "How much of the way to go. 0 stays, 1 lands on the surface." },
    lift: { kind: "data", type: "float", default: 0, description: "Then moves points off the surface, along its normal." },
  },
  outputs: { geometry: { kind: "data", type: "geometry", description: "The projected points. Moving them drops N unless Surface Normal is on." } },
  props: {
    method: {
      type: "string",
      default: "ray",
      label: "Method",
      control: "select",
      options: [{ value: "ray", label: "Project Rays" }, { value: "nearest", label: "Minimum Distance" }],
      description: "Minimum Distance goes to the closest place on the surface, whatever the direction.",
    },
    directionFrom: {
      type: "string",
      default: "normal",
      label: "Direction From",
      control: "select",
      options: [{ value: "normal", label: "Normal" }, { value: "vector", label: "Vector" }],
      description: "Normal uses the points' N, or the faces when there is none.",
    },
    facing: {
      type: "string",
      default: "forward",
      label: "Direction Type",
      control: "select",
      options: [{ value: "forward", label: "Forward" }, { value: "reverse", label: "Reverse" }, { value: "both", label: "Bidirectional" }],
      description: "Bidirectional looks both ways and takes the closer hit, or the farther one with Farthest Surface.",
    },
    farthest: { type: "bool", default: false, label: "Farthest Surface", description: "Take the last surface a ray meets instead of the first." },
    limitDistance: { type: "bool", default: false, label: "Limit Distance", description: "Ignore a surface further away than Max Distance." },
    transform: { type: "bool", default: true, label: "Transform Points", description: "Off leaves the points in place and only writes the attributes and group below." },
    surfaceNormal: { type: "bool", default: false, label: "Surface Normal", description: "Set N of each point that hits to the surface's normal." },
    distanceAttribute: { type: "string", default: "", label: "Distance Attribute", description: "Point attribute for the distance to the surface, -1 for a miss. Empty makes none." },
    hitGroup: groupName("Hit Group", "Points that found the surface."),
    group: { type: "string", default: "", label: "Group", description: "Points to project; empty is all. Takes any pattern the Group node's Base Group takes." },
    surfaceGroup: { type: "string", default: "", label: "Surface Group", description: "Primitives of the surface to land on; empty is all." },
  },
} as const satisfies NodeDefinition;

/** Shared by Reduce and Remesh. */
const holdSeams = {
  type: "bool",
  default: true,
  label: "Hold Seams",
  description: "Keep the lines where a primitive group, a primitive attribute or a vertex attribute such as uv changes.",
} as const;

export const reduceDefinition = {
  apiVersion: 1,
  label: "Reduce",
  description: "Lower the number of polygons while keeping the shape: flat areas go first, corners and edges last. A solid stays solid.",
  category: "adjust",
  tags: ["decimate", "simplify", "polyreduce", "low poly", "optimise", "mesh", "3d", "geometry"],
  icon: "Gauge",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry", description: "Polygons to reduce. Faces that touch without sharing points count as open there: Fuse first." },
    percent: { kind: "data", type: "float", default: 50, min: 0, max: 100, description: "Share of the triangles to keep when Target is Percent." },
    count: { kind: "data", type: "int", default: 1000, min: 0, description: "Triangles to keep when Target is Count." },
  },
  outputs: { geometry: { kind: "data", type: "geometry", description: "Triangles, no more than asked for unless fewer would break the surface. N is dropped; add a Normal node for a new one." } },
  props: {
    target: {
      type: "string",
      default: "percent",
      label: "Target",
      control: "select",
      options: [{ value: "percent", label: "Percent" }, { value: "count", label: "Count" }],
      description: "Both count triangles, so a square is two.",
    },
    holdBoundary: { type: "bool", default: false, label: "Hold Boundary", description: "Leave open edges exactly as they are, to fit a neighbouring piece. Off, they keep their shape with fewer points." },
    holdSeams,
    group: { type: "string", default: "", label: "Group", description: "Primitives to reduce; empty is all. The rest, and the points they use, stay." },
  },
} as const satisfies NodeDefinition;

export const remeshDefinition = {
  apiVersion: 1,
  label: "Remesh",
  description: "Rebuild a surface from even triangles of about one edge length. Creases, open edges and seams stay, and a solid stays solid.",
  category: "adjust",
  tags: ["retopology", "isotropic", "triangulate", "even", "uniform", "mesh", "3d", "geometry"],
  icon: "Aperture",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry", description: "Polygons to rebuild. Faces that touch without sharing points count as open there: Fuse first." },
    length: { kind: "data", type: "float", default: 0.1, min: 0, description: "Edge length to aim for, above zero. Edges end up between about 0.8 and 1.33 times it; a detail smaller than that keeps its own." },
    creaseAngle: { kind: "data", type: "float", default: 40, min: 0, max: 180, description: "Edges that bend by more than this many degrees stay sharp. 180 rounds everything." },
  },
  outputs: { geometry: { kind: "data", type: "geometry", description: "Triangles on the original surface. N is dropped; add a Normal node for a new one." } },
  props: {
    iterations: { type: "int", default: 5, min: 0, max: 50, label: "Iterations", description: "More rounds make the triangles more even." },
    holdSeams,
    group: { type: "string", default: "", label: "Group", description: "Primitives to rebuild; empty is all. The rest, and the edges they share, stay." },
  },
} as const satisfies NodeDefinition;

export const shapingNodeDefinitions = Object.freeze([
  ["cascade.geo.PolyExtrude", polyExtrudeDefinition],
  ["cascade.geo.Revolve", revolveDefinition],
  ["cascade.geo.Mirror", mirrorDefinition],
  ["cascade.geo.Clip", clipDefinition],
  ["cascade.geo.Sweep", sweepDefinition],
  ["cascade.geo.Subdivide", subdivideDefinition],
  ["cascade.geo.Scatter", scatterDefinition],
  ["cascade.geo.Mountain", mountainDefinition],
  ["cascade.geo.Bend", bendDefinition],
  ["cascade.geo.Twist", twistDefinition],
  ["cascade.geo.Taper", taperDefinition],
  ["cascade.geo.Ray", rayDefinition],
  ["cascade.geo.Reduce", reduceDefinition],
  ["cascade.geo.Remesh", remeshDefinition],
] as const);
