import type { NodeDefinition } from "@cascade/contracts";

export const rectangleDefinition = {
  apiVersion: 1,
  label: "Rectangle",
  description: "A closed four-point polygon, counter-clockwise from bottom-left.",
  category: "generate",
  tags: ["box", "polygon", "shape", "square"],
  icon: "Square",
  runsOn: "portable",
  inputs: {
    size: { kind: "data", type: "vec2", default: [1, 1] },
    center: { kind: "data", type: "vec2", default: [0, 0] },
  },
  outputs: { geometry: { kind: "data", type: "geometry" } },
} as const satisfies NodeDefinition;

export const circleDefinition = {
  apiVersion: 1,
  label: "Circle",
  description:
    "A closed circle, as one cubic Bezier chain or as a polygon of divisions segments.",
  category: "generate",
  tags: ["ellipse", "round", "polygon", "shape"],
  icon: "Circle",
  runsOn: "portable",
  inputs: {
    center: { kind: "data", type: "vec2", default: [0, 0] },
    radius: { kind: "data", type: "vec2", default: [1, 1] },
    divisions: {
      kind: "data",
      type: "int",
      default: 32,
      min: 3,
      step: 1,
      description: "Segments of the polygonal form. Ignored by the Bezier form.",
    },
  },
  outputs: { geometry: { kind: "data", type: "geometry" } },
  props: {
    type: {
      type: "string",
      default: "bezier",
      label: "Primitive Type",
      control: "select",
      options: ["bezier", "poly"],
      description:
        "A Bezier circle is a circle; a polygon of any division count is visibly a polygon in print.",
    },
  },
} as const satisfies NodeDefinition;

export const transformDefinition = {
  apiVersion: 1,
  label: "Transform",
  description: "Scale, rotate and translate geometry about a pivot, in 2D or 3D.",
  category: "adjust",
  tags: ["move", "rotate", "scale", "mirror", "geometry", "pivot", "3d"],
  icon: "Move",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry", description: "2D geometry stays 2D unless the transform leaves the plane." },
    translate: { kind: "data", type: "vec3", alsoAccepts: ["vec2"], default: [0, 0, 0] },
    rotate: {
      kind: "data",
      type: "vec3",
      alsoAccepts: ["float"],
      default: [0, 0, 0],
      description: "Degrees about x, y and z, counter-clockwise. One number turns about z.",
    },
    scale: { kind: "data", type: "vec3", alsoAccepts: ["vec2"], default: [1, 1, 1], description: "A negative value mirrors." },
    uniformScale: { kind: "data", type: "float", default: 1, description: "Multiplies all three scales." },
    pivot: { kind: "data", type: "vec3", alsoAccepts: ["vec2"], default: [0, 0, 0] },
  },
  outputs: { geometry: { kind: "data", type: "geometry" } },
  props: {
    rotateOrder: {
      type: "string",
      default: "xyz",
      label: "Rotate Order",
      control: "select",
      options: ["xyz", "xzy", "yxz", "yzx", "zxy", "zyx"],
      description: "First letter turns first.",
    },
  },
} as const satisfies NodeDefinition;

export const mergeDefinition = {
  apiVersion: 1,
  label: "Merge",
  description: "Concatenate geometries, taking the union of their attributes.",
  category: "composite",
  tags: ["combine", "concatenate", "union", "geometry", "join", "together"],
  icon: "GitMerge",
  runsOn: "portable",
  inputs: { inputs: { kind: "data", type: "geometry", variadic: true } },
  outputs: { geometry: { kind: "data", type: "geometry" } },
} as const satisfies NodeDefinition;

export const copyToPointsDefinition = {
  apiVersion: 1,
  label: "Copy to Points",
  description: "Instance one geometry onto every point of another.",
  category: "generate",
  tags: ["instance", "scatter", "copy", "points", "stamp", "repeat", "duplicate", "clone", "pattern"],
  icon: "Copy",
  runsOn: "portable",
  inputs: {
    source: { kind: "data", type: "geometry" },
    target: { kind: "data", type: "geometry" },
  },
  outputs: { geometry: { kind: "data", type: "geometry" } },
  props: {
    targetGroup: {
      type: "string",
      default: "",
      label: "Target Group",
      description: "Copy onto this point group only; empty means every point.",
    },
    useTargetOrientations: {
      type: "bool",
      default: true,
      label: "Transform Using Target Point Orientations",
      description: "Read pscale and N from the target points. A 3D source aims +Z along N and also reads transform, orient, up, v, scale, rot, trans and pivot.",
    },
    pack: {
      type: "bool",
      default: false,
      label: "Pack and Instance",
      description: "Place one shared shape many times instead of copying it, so a heavy shape on many points stays light. Unpack turns the copies into ordinary geometry. A source that already holds packed copies has those placed as they are, one level deep, whether this is on or off.",
    },
  },
} as const satisfies NodeDefinition;

export const unpackDefinition = {
  apiVersion: 1,
  label: "Unpack",
  description: "Turn packed copies into ordinary geometry that every node can edit.",
  category: "adjust",
  tags: ["packed", "instance", "copy", "expand", "points", "geometry", "3d"],
  icon: "PackageOpen",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry", description: "Packed copies, as Copy to Points makes with Pack and Instance on. Anything else in it passes through unchanged." },
  },
  outputs: {
    geometry: { kind: "data", type: "geometry", description: "Every copy as its own points and faces. A copy passes on its attributes and groups; where the shape has an attribute of the same name, the shape's is kept." },
  },
} as const satisfies NodeDefinition;

export const svgExportDefinition = {
  apiVersion: 1,
  label: "SVG Export",
  description: "Write geometry as an SVG document, one group element per group.",
  category: "export",
  tags: ["vector", "plotter", "svg", "write", "file", "save", "line drawing", "pen plotter"],
  icon: "FileDown",
  runsOn: "portable",
  capabilities: ["assets"],
  inputs: { geometry: { kind: "data", type: "geometry" } },
  outputs: {
    svg: { kind: "data", type: "string" },
    asset: { kind: "data", type: "asset" },
  },
  props: {
    filename: { type: "string", default: "geometry.svg", label: "Filename", description: "Name of the SVG file written." },
    width: {
      type: "float",
      default: 0,
      min: 0,
      label: "Width",
      description: "0 derives the width from the geometry bounds.",
    },
    height: { type: "float", default: 0, min: 0, label: "Height", description: "Document height in user units; 0 follows the geometry's aspect from the width." },
    margin: { type: "float", default: 0, label: "Margin", description: "Space kept around the geometry, in user units." },
    /**
     * An explicit world rectangle, `[minX, minY, maxX, maxY]`, instead of the
     * geometry's own bounds. All zero derives them as before.
     *
     * A frame sequence needs it: derived bounds give every frame its own
     * viewBox, so a growing drawing appears to zoom out over the animation.
     */
    bounds: { type: "vec4", default: [0, 0, 0, 0], label: "Bounds", description: "Fixed area to export as [minX, minY, maxX, maxY]; all zero fits the geometry." },
    /** A ground behind the drawing. Fully transparent leaves the document
     *  transparent, which is what plotter work wants. */
    background: {
      type: "color",
      default: [0, 0, 0, 0],
      label: "Background",
      description: "A ground behind the drawing. Transparent by default, because a plotter wants paper.",
    },
    stroke: {
      type: "color",
      default: [0, 0, 0, 1],
      label: "Stroke",
      description: "Fallback for a primitive with no Cd attribute.",
    },
    strokeWidth: {
      type: "float",
      default: 1,
      min: 0,
      label: "Stroke Width",
      description: "Fallback for a primitive with no width attribute.",
    },
    opacity: {
      type: "float",
      default: 1,
      min: 0,
      max: 1,
      label: "Opacity",
      description: "Fallback for a primitive with no opacity attribute.",
    },
    fillMode: {
      type: "string",
      default: "none",
      label: "Fill Mode",
      control: "select",
      options: ["none", "solid"],
      description: "none leaves primitives unfilled, which is what plotter work wants.",
    },
    fill: {
      type: "color",
      default: [1, 1, 1, 1],
      label: "Fill",
      description: "Fill colour, used only when Fill Mode is solid.",
    },
    pointRadius: {
      type: "float",
      default: 0.5,
      min: 0,
      label: "Point Radius",
      description: "Fallback radius for a loose point with no pscale.",
    },
    precision: {
      type: "int",
      default: 3,
      min: 0,
      max: 15,
      step: 1,
      label: "Precision",
      description: "Decimal places on emitted coordinates.",
    },
  },
} as const satisfies NodeDefinition;

export const renderDefinition = {
  apiVersion: 1,
  label: "Render",
  description: "Draw a scene through a camera, as a raster; 3D faces that share edges are shaded.",
  category: "generate",
  tags: ["raster", "draw", "camera", "scene", "preview", "image", "picture of a 3d scene"],
  icon: "Camera",
  runsOn: "portable",
  capabilities: ["assets"],
  optionalCapabilities: ["gpu"],
  // 2: shaded scenes are drawn on the graphics card where there is one.
  // 4: under lights, materials (rough, metallic, Ce) and smooth N.
  version: 4,
  inputs: {
    /**
     * A scene, or a geometry — `geometry` widens to `scene`, so wiring a
     * geometry straight in still works and arrives through `asScene`.
     *
     * Taking a scene rather than a geometry is what makes the viewport and this
     * node incapable of disagreeing about framing: both read the same object,
     * so the picture on screen and the picture in the PNG come from one camera
     * and one list of geometry rather than from two paths that have to be kept
     * in step by hand.
     */
    scene: { kind: "data", type: "scene" },
    /**
     * The camera, and required in the sense that matters: it may come from the
     * scene instead, but it may not be invented. A render with an implicit
     * camera is a render nobody can reproduce, and `cascade.core.Camera` is one
     * node away.
     *
     * Wired here it **overrides** the scene's own camera, which is what lets one
     * scene be rendered from several viewpoints without rebuilding it — and is
     * also why the viewport's navigated camera never reaches this node. A view
     * you dragged is not a document.
     */
    camera: { kind: "data", type: "camera" },
  },
  outputs: {
    image: { kind: "data", type: "image" },
    asset: { kind: "data", type: "asset" },
  },
  props: {
    /** Pixels. Separate from the camera's own `resolution`, which describes
     *  the frame the projection assumes — so a preview renders small and frames
     *  identically to the full-size render. */
    size: { type: "vec2i", default: [1280, 720], min: 16, max: 8192, description: "Output size in pixels (width, height)." },
    filename: { type: "string", default: "render.png", label: "Filename", description: "Name of the image written." },
    background: { type: "color", default: [0, 0, 0, 0], label: "Background", description: "Background colour (RGBA, 0..1); the default is transparent." },
    /** Fallback for a primitive with no `Cd`, exactly as SvgExport's is. */
    stroke: { type: "color", default: [0, 0, 0, 1], label: "Stroke", description: "Line colour for primitives that carry no colour of their own." },
    strokeWidth: { type: "float", default: 1, min: 0, max: 200, step: 0.05, description: "Line width in pixels." },
    opacity: { type: "float", default: 1, min: 0, max: 1, step: 0.01, description: "Overall opacity, 0..1." },
    fill: { type: "color", default: [0.72, 0.72, 0.74, 1], label: "Fill", description: "Colour of shaded faces with no Cd." },
    /** Points no primitive claimed. Off by default: a trail system has
     *  thousands of vertices and a dot on every one buries the strokes. */
    drawPoints: { type: "bool", default: false, label: "Draw Loose Points", description: "Draw points that no primitive uses; off by default so trails stay clean." },
    pointRadius: { type: "float", default: 1.5, min: 0, max: 50, step: 0.1, description: "Radius of loose points in pixels." },
    groundShadow: { type: "float", default: 0, min: 0, max: 1, step: 0.01, label: "Ground Shadow", description: "Darkness of the shadow that shaded faces throw on a level floor at their lowest point; 0 is none. It falls along the first distant light that points down, else straight down. Nothing is drawn with the camera below the floor. Only in this picture: the 3D view and the web player do not show it." },
    groundShadowSoftness: { type: "float", default: 0.5, min: 0, max: 1, step: 0.01, label: "Shadow Softness", description: "How much the ground shadow blurs with height above the floor; 0 is a hard edge." },
  },
} as const satisfies NodeDefinition;

/**
 * `cascade.geo.FromRects` — the conversion, as a node.
 *
 * Named for what it does rather than for Houdini, which has no equivalent:
 * `Rects` would read as a node that *produces* them, and `Convert` would be a
 * general node with one mode in it.
 *
 * The whole point is that this is the only place `rects` is understood.
 * `SvgExport`, `Render` and the viewport keep taking `geometry` and learn
 * nothing — which is the argument a sketch agent made as owner of the
 * consuming code, against adding a second input to the exporter.
 *
 * There is deliberately **no implicit `rects` → `geometry` conversion** in the
 * type table. It would let a rects output wire straight into a geometry input,
 * and the flip below would then happen invisibly or not at all — a picture
 * silently mirrored is exactly the failure this node's `origin` prop exists to
 * make a decision.
 */
export const fromRectsDefinition = {
  apiVersion: 1,
  label: "From Rects",
  description: "Convert rects into geometry, one closed polygon each, keeping the tag.",
  category: "generate",
  tags: ["rects", "boxes", "polygon", "detection", "layout"],
  icon: "Frame",
  runsOn: "portable",
  inputs: {
    rects: { kind: "data", type: "rects" },
    /** The frame the rects were measured against, for the flip. */
    height: {
      kind: "data",
      type: "float",
      default: 0,
      min: 0,
      description: "Image height, for Top Left. Zero means no flip.",
    },
  },
  outputs: { geometry: { kind: "data", type: "geometry" } },
  props: {
    origin: {
      type: "string",
      default: "top-left",
      control: "select",
      options: [
        { value: "top-left", label: "Top Left - raster, needs a height" },
        { value: "bottom-left", label: "Bottom Left - already +Y up" },
      ],
      label: "Origin",
      description:
        "Where y is measured from. Raster rects need flipping or the SVG comes out mirrored.",
    },
  },
} as const satisfies NodeDefinition;

export const geoNodeDefinitions = Object.freeze([
  ["cascade.geo.Rectangle", rectangleDefinition],
  ["cascade.geo.Circle", circleDefinition],
  ["cascade.geo.Transform", transformDefinition],
  ["cascade.geo.Merge", mergeDefinition],
  ["cascade.geo.CopyToPoints", copyToPointsDefinition],
  ["cascade.geo.Unpack", unpackDefinition],
  ["cascade.geo.SvgExport", svgExportDefinition],
  ["cascade.geo.Render", renderDefinition],
  ["cascade.geo.FromRects", fromRectsDefinition],
] as const);
