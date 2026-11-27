import type { NodeDefinition } from "@cascade/contracts";

/**
 * The image library's declarations: `cascade.image.*`, the eleven nodes that
 * were Studio classes until 2026-11-07, with the same module ids, ports and
 * prop names, so a saved graph loads unchanged.
 *
 * Literal and small on purpose: these sit in Studio's first-paint bundle with
 * the rest of the built-in list, and each node's body loads behind a dynamic
 * import the first time it cooks (`index.ts`).
 *
 * Every node is `portable` with `assets`: an image arrives as an `ImageRef`
 * and leaves as one, through the host's in-memory image contract (`io.ts`).
 */

export const contactSheetDefinition = {
  apiVersion: 1,
  label: "Contact Sheet",
  description: "Lay images out as one labelled grid (contact sheet, side by side, comparison, proof sheet, poster wall). Takes wired images, a Folder list, or a list of paths in `items`; labels, columns, cell size, cover-crop to an aspect, gap, background, PNG or JPEG.",
  category: "layout",
  tags: ["contact sheet", "side by side", "compare", "grid", "proof", "thumbnails", "labels", "overview", "folder", "poster", "montage", "video frames", "frame grab", "storyboard"],
  icon: "LayoutGrid",
  runsOn: "server",
  // `shell` and `files` are only used for video items and `out`; a host without them still sheets images.
  capabilities: ["assets", "shell", "files"],
  inputs: {
    images: { kind: "data", type: "image", variadic: true },
    /** More images after the wired ones: image values or project-relative paths. */
    list: { kind: "data", type: "array", description: "More images after the wired ones: image values or project-relative paths, for example a Folder's list." },
  },
  outputs: {
    image: { kind: "data", type: "image" },
    asset: { kind: "data", type: "asset" },
    info: { kind: "data", type: "object", description: "The layout: sheet size, columns, rows, cell size and each cell's rectangle and label." },
  },
  props: {
    items: { type: "string", default: "", description: "Extra tiles, one per line as `label|path` (or `label=path`), placed before the wired images and the list. A path that is empty or missing leaves a blank cell." },
    base: { type: "string", default: "", description: "Folder that relative `items` paths resolve against; empty: the project folder." },
    frames: { type: "int", default: 1, min: 1, max: 64, description: "Video items without `@` (clip.mp4): this many frames per clip, evenly spaced, each its own cell labelled with its time. A path like clip.mp4@12.5 (seconds), clip.mp4@0.25 (fraction of the duration) or clip.mp4@25% gives that one frame. Needs ffmpeg and ffprobe in cascade.json `commands` and the `video` library." },
    out: { type: "string", default: "", description: "Also write the sheet to this project path (a folder listed in cascade.json `writes`, or .cascade-cache); empty: only the asset. The path is in `info.file`." },
    fit: {
      type: "string", default: "contain", control: "select",
      description: "contain: the whole image in its cell, letterboxed. cover: fill the cell and crop the overflow (a poster wall).",
      options: [{ value: "contain", label: "Contain" }, { value: "cover", label: "Cover (crop)" }],
    },
    aspect: { type: "float", default: 0, min: 0, max: 16, description: "Cell width divided by height (0.8 = 4:5 portrait). 0: as tall as the tallest image needs. Needs cellWidth." },
    margin: { type: "int", default: -1, min: -1, max: 512, description: "Pixels around the whole sheet. -1: the same as gap, so 0 with gap 0 is gapless." },
    quality: { type: "int", default: 85, min: 1, max: 100, description: "JPEG quality when the filename ends .jpg or .jpeg; ignored for PNG." },
    columns: { type: "int", default: 0, min: 0, max: 64, description: "0: as square as the count allows." },
    gap: { type: "int", default: 16, min: 0, max: 512, description: "Pixels between cells." },
    background: { type: "color", default: [1, 1, 1, 1], label: "Background", description: "Sheet background colour." },
    cellWidth: { type: "int", default: 0, min: 0, max: 8192, description: "0: images at their own size. Otherwise each is scaled to fit this width." },
    labels: { type: "string", default: "", description: "One label per line, in image order (after the `items` labels)." },
    labelSize: { type: "int", default: 14, min: 6, max: 128, description: "Label text size in pixels." },
    labelColor: { type: "color", default: [0.1, 0.1, 0.1, 1], label: "Label Colour", description: "Label text colour." },
    filename: { type: "string", default: "contact-sheet.png", label: "Filename", description: "Name the sheet is written under when it is exported." },
  },
} as const satisfies NodeDefinition;

export const colorDefinition = {
  apiVersion: 1,
  label: "Color",
  description: "A solid colour.",
  category: "generate",
  tags: ["solid", "fill", "flat"],
  icon: "Square",
  runsOn: "portable",
  capabilities: ["assets"],
  outputs: { image: { kind: "data", type: "image" } },
  props: {
    color: { type: "color", default: [1, 1, 1, 1], label: "Color", description: "The fill colour (RGBA, 0..1)." },
    resolution: { type: "vec2i", default: [512, 512], min: 1, max: 16384, label: "Resolution", description: "Output size in pixels (width, height)." },
  },
} as const satisfies NodeDefinition;

export const checkersDefinition = {
  apiVersion: 1,
  label: "Checkers",
  description: "A checkerboard of two colours, sized by cell size or by number of divisions.",
  category: "generate",
  tags: ["checkerboard", "grid", "test pattern"],
  icon: "Grid",
  runsOn: "portable",
  capabilities: ["assets"],
  outputs: { image: { kind: "data", type: "image" } },
  props: {
    color1: { type: "color", default: [1, 1, 1, 1], label: "Color 1", description: "The first cell colour (RGBA, 0..1)." },
    color2: { type: "color", default: [0, 0, 0, 1], label: "Color 2", description: "The second cell colour (RGBA, 0..1)." },
    mode: {
      description: "Size: cells are a fixed pixel size. Divisions: a fixed number of cells across.",
      type: "string", default: "size", label: "Mode", control: "select",
      options: [{ value: "size", label: "Size" }, { value: "divisions", label: "Divisions" }],
    },
    size: { type: "float", default: 32, min: 1, max: 512, step: 0.1, label: "Size", description: "Cell size in pixels (mode Size)." },
    divisions: { type: "int", default: 16, min: 1, max: 512, step: 1, label: "Divisions", description: "Cells across (mode Divisions)." },
    centered: { type: "bool", default: false, label: "Centered", description: "Centre the pattern on the image instead of starting at the top-left corner." },
    resolution: { type: "vec2i", default: [512, 512], min: 1, max: 16384, label: "Resolution", description: "Output size in pixels (width, height)." },
  },
} as const satisfies NodeDefinition;

export const noiseDefinition = {
  apiVersion: 1,
  label: "Noise",
  description: "Fractal simplex noise, grey.",
  category: "generate",
  tags: ["simplex", "fractal", "texture", "random"],
  icon: "Cloud",
  runsOn: "portable",
  capabilities: ["assets"],
  outputs: { image: { kind: "data", type: "image" } },
  props: {
    seed: { type: "int", default: 0, min: 0, max: 10000, step: 1, label: "Seed", description: "Changes the pattern; the same seed always gives the same image." },
    scale: { type: "float", default: 0.01, min: 0.001, max: 1, step: 0.001, label: "Scale", description: "Feature size: smaller values give larger shapes." },
    iterations: { type: "int", default: 4, min: 1, max: 8, step: 1, label: "Iterations", description: "Octaves of detail layered on top of each other." },
    resolution: { type: "vec2i", default: [512, 512], min: 1, max: 16384, label: "Resolution", description: "Output size in pixels (width, height)." },
  },
} as const satisfies NodeDefinition;

export const rampDefinition = {
  apiVersion: 1,
  label: "Ramp",
  description: "A colour ramp: horizontal, vertical, radial or concentric.",
  category: "generate",
  tags: ["gradient", "background", "radial", "colour stops"],
  icon: "Gradient",
  runsOn: "portable",
  capabilities: ["assets"],
  outputs: { image: { kind: "data", type: "image" } },
  props: {
    type: {
      description: "Direction of the ramp: horizontal, vertical, radial or concentric.",
      type: "string", default: "horizontal", label: "Type", control: "select",
      options: [
        { value: "horizontal", label: "Horizontal" },
        { value: "vertical", label: "Vertical" },
        { value: "radial", label: "Radial" },
        { value: "concentric", label: "Concentric" },
      ],
    },
    points: {
      type: "array",
      label: "Ramp",
      description: "{ position, color, interpolation: linear | smooth | constant } stops.",
      default: [
        { position: 0, color: { r: 0, g: 0, b: 0 }, interpolation: "linear" },
        { position: 1, color: { r: 1, g: 1, b: 1 }, interpolation: "linear" },
      ],
    },
    resolution: { type: "vec2i", default: [512, 512], min: 1, max: 16384, label: "Resolution", description: "Output size in pixels (width, height)." },
  },
} as const satisfies NodeDefinition;

export const textDefinition = {
  apiVersion: 1,
  label: "Text",
  description: "Text drawn with a CSS font family, or a font file from the project.",
  category: "type",
  tags: ["font", "caption", "label", "typography", "headline"],
  icon: "Type",
  runsOn: "portable",
  capabilities: ["assets"],
  inputs: {
    content: { kind: "data", type: "string", description: "Used instead of the Text prop when wired, such as the string from Text Animate." },
    fade: { kind: "data", type: "float", description: "Multiplies Opacity when wired, 0 to 1, such as the opacity from Sequence or Keyframes." },
  },
  outputs: { image: { kind: "data", type: "image" } },
  props: {
    text: { type: "string", default: "Hello, World!", label: "Text", control: "textarea", description: "The text to draw; line breaks start a new line." },
    font: {
      type: "string", default: "Inter, system-ui, sans-serif", label: "Font",
      description: "A CSS font family list, or a project font file (.otf, .ttf, .woff, .woff2); a file that is not there falls back to sans-serif.",
    },
    fontSize: { type: "float", default: 48, min: 1, max: 500, step: 1, label: "Font Size", control: "slider", description: "Type size in pixels." },
    fontWeight: {
      description: "Weight of the typeface: normal, bold or 100 to 900.",
      type: "string", default: "normal", label: "Font Weight", control: "select",
      options: [
        { value: "normal", label: "Normal" },
        { value: "bold", label: "Bold" },
        { value: "100", label: "Thin (100)" },
        { value: "200", label: "Extra Light (200)" },
        { value: "300", label: "Light (300)" },
        { value: "500", label: "Medium (500)" },
        { value: "600", label: "Semi Bold (600)" },
        { value: "700", label: "Bold (700)" },
        { value: "800", label: "Extra Bold (800)" },
        { value: "900", label: "Black (900)" },
      ],
    },
    fontStyle: {
      description: "Normal, italic or oblique.",
      type: "string", default: "normal", label: "Font Style", control: "select",
      options: [{ value: "normal", label: "Normal" }, { value: "italic", label: "Italic" }, { value: "oblique", label: "Oblique" }],
    },
    alignH: {
      description: "Horizontal alignment of the text block in the frame.",
      type: "string", default: "center", label: "Horizontal Align", control: "select",
      options: [{ value: "left", label: "Left" }, { value: "center", label: "Center" }, { value: "right", label: "Right" }],
    },
    alignV: {
      description: "Vertical alignment of the text block in the frame.",
      type: "string", default: "middle", label: "Vertical Align", control: "select",
      options: [{ value: "top", label: "Top" }, { value: "middle", label: "Middle" }, { value: "bottom", label: "Bottom" }],
    },
    color: { type: "color", default: [1, 1, 1, 1], label: "Color", description: "Text colour (RGBA, 0..1)." },
    backgroundColor: { type: "color", default: [0, 0, 0, 0], label: "Background", description: "Fill behind the text; the default is transparent." },
    resolution: { type: "vec2i", default: [512, 512], min: 1, max: 16384, label: "Resolution", description: "Output size in pixels (width, height)." },
    offset: { type: "vec2", default: [0, 0], min: -2048, max: 2048, step: 1, label: "Offset", description: "Move the text from its aligned position, in pixels." },
    rotation: { type: "float", default: 0, min: -180, max: 180, step: 0.1, label: "Rotation", control: "slider", description: "Rotate the text about its centre, in degrees." },
    letterSpacing: { type: "float", default: 0, min: -50, max: 100, step: 0.5, label: "Letter Spacing", control: "slider", description: "Extra space between letters, in pixels (tracking). Negative tightens." },
    lineHeight: { type: "float", default: 1.2, min: 0.5, max: 3, step: 0.05, label: "Line Height", control: "slider", description: "Line spacing as a multiple of the font size." },
    opacity: { type: "float", default: 1, min: 0, max: 1, step: 0.01, label: "Opacity", control: "slider", description: "Text opacity, 0..1." },
  },
} as const satisfies NodeDefinition;

export const imageDefinition = {
  apiVersion: 1,
  label: "File",
  description: "An image file from the project, or an image input, optionally resized.",
  category: "load",
  tags: ["file", "open", "photo", "png", "jpeg", "import"],
  icon: "FileImage",
  runsOn: "portable",
  capabilities: ["assets"],
  inputs: { image: { kind: "data", type: "image", description: "Used instead of the file when wired." } },
  outputs: { image: { kind: "data", type: "image" } },
  props: {
    file: { type: "string", default: "", label: "File", description: "A project-relative image path." },
    resolutionMode: {
      description: "Original keeps the file's size; Max Resolution only shrinks a larger image; Fixed Resolution resizes to the given size.",
      type: "string", default: "original", label: "Resolution Mode", control: "select",
      options: [{ value: "original", label: "Original" }, { value: "max", label: "Max Resolution" }, { value: "fixed", label: "Fixed Resolution" }],
    },
    maxResolution: { type: "vec2i", default: [2048, 2048], min: 1, max: 16384, label: "Max Resolution", description: "Largest width and height allowed in Max Resolution mode." },
    fixedResolution: { type: "vec2i", default: [512, 512], min: 1, max: 16384, label: "Fixed Resolution", description: "Width and height in Fixed Resolution mode." },
  },
} as const satisfies NodeDefinition;

export const cairnAssetDefinition = {
  apiVersion: 1,
  label: "Cairn Asset",
  description: "An image asset held in Cairn, by address, optionally resized. Headless hosts only (cascade run, the MCP): they ask the cairn CLI for the file.",
  category: "load",
  tags: ["cairn", "asset", "address", "photo", "import"],
  icon: "FileImage",
  runsOn: "portable",
  capabilities: ["assets"],
  inputs: {},
  outputs: { image: { kind: "data", type: "image" } },
  props: {
    address: { type: "string", default: "", label: "Address", description: "cairn:asset/<id>@v5, cairn:asset/<id>@latest, or cairn:asset/<id> (the newest version). Image assets only." },
    resolutionMode: {
      description: "Original keeps the asset's size; Max Resolution only shrinks a larger image; Fixed Resolution resizes to the given size.",
      type: "string", default: "original", label: "Resolution Mode", control: "select",
      options: [{ value: "original", label: "Original" }, { value: "max", label: "Max Resolution" }, { value: "fixed", label: "Fixed Resolution" }],
    },
    maxResolution: { type: "vec2i", default: [2048, 2048], min: 1, max: 16384, label: "Max Resolution", description: "Largest width and height allowed in Max Resolution mode." },
    fixedResolution: { type: "vec2i", default: [512, 512], min: 1, max: 16384, label: "Fixed Resolution", description: "Width and height in Fixed Resolution mode." },
  },
} as const satisfies NodeDefinition;

export const blurDefinition = {
  apiVersion: 1,
  label: "Blur",
  description: "Box (three passes, fast) or true Gaussian blur.",
  category: "adjust",
  tags: ["soften", "gaussian", "defocus", "smooth"],
  icon: "Droplets",
  runsOn: "portable",
  capabilities: ["assets"],
  inputs: { image: { kind: "data", type: "image" } },
  outputs: { image: { kind: "data", type: "image" } },
  props: {
    method: {
      description: "Box is three fast passes; Gaussian is the accurate blur.",
      type: "string", default: "box", label: "Method", control: "select",
      options: [{ value: "box", label: "Box (Fast)" }, { value: "gaussian", label: "Gaussian (Accurate)" }],
    },
    radius: { type: "float", default: 5, min: 0, max: 100, step: 0.1, label: "Radius", description: "Blur size in pixels." },
    wrapEdges: { type: "bool", default: false, label: "Wrap Edges", description: "Treat the image as tiling so the blur wraps around the edges instead of fading out." },
  },
} as const satisfies NodeDefinition;

export const normalMapDefinition = {
  apiVersion: 1,
  label: "Normal Map",
  description: "A normal map from the red (or grey) channel as height.",
  category: "adjust",
  tags: ["height", "bump", "relief", "shading", "texture"],
  icon: "Box",
  runsOn: "portable",
  capabilities: ["assets"],
  inputs: { image: { kind: "data", type: "image" } },
  outputs: { image: { kind: "data", type: "image" } },
  props: {
    scale: { type: "float", default: 1, min: 0, max: 10, step: 0.1, label: "Scale", description: "Strength of the relief: higher values give steeper normals." },
    flipX: { type: "bool", default: false, label: "Flip X", description: "Invert the X (red) direction of the normals." },
    flipY: { type: "bool", default: false, label: "Flip Y", description: "Invert the Y (green) direction of the normals." },
  },
} as const satisfies NodeDefinition;

export const resizeDefinition = {
  apiVersion: 1,
  label: "Resize",
  description: "Scale an image, or resize it to a fixed size, bilinear.",
  category: "adjust",
  tags: ["scale", "size", "resample", "dimensions", "shrink", "enlarge"],
  icon: "Maximize2",
  runsOn: "portable",
  capabilities: ["assets"],
  inputs: { image: { kind: "data", type: "image" } },
  outputs: { image: { kind: "data", type: "image" } },
  props: {
    mode: {
      description: "Scale multiplies the size; Fixed sets an exact width and height.",
      type: "string", default: "scale", label: "Mode", control: "select",
      options: [{ value: "scale", label: "Scale" }, { value: "fixed", label: "Fixed" }],
    },
    scale: { type: "float", default: 1, min: 0.1, max: 10, step: 0.1, label: "Scale", description: "Scale mode: size multiplier (1 keeps the size)." },
    width: { type: "int", default: 512, min: 1, max: 16384, step: 1, label: "Width", description: "Fixed mode: output width in pixels." },
    height: { type: "int", default: 512, min: 1, max: 16384, step: 1, label: "Height", description: "Fixed mode: output height in pixels." },
  },
} as const satisfies NodeDefinition;

export const transformDefinition = {
  apiVersion: 1,
  label: "Transform",
  description: "Rotate, translate and scale an image about a pivot.",
  category: "adjust",
  tags: ["rotate", "move", "scale", "flip", "pivot", "offset"],
  icon: "Move",
  runsOn: "portable",
  capabilities: ["assets"],
  inputs: { image: { kind: "data", type: "image" } },
  outputs: { image: { kind: "data", type: "image" } },
  props: {
    translate: { type: "vec2", default: [0, 0], min: -2048, max: 2048, step: 1, label: "Translate", description: "Move the image by this many pixels (x, y)." },
    rotation: { type: "float", default: 0, min: -180, max: 180, step: 0.1, label: "Rotation", description: "Rotation about the pivot, in degrees." },
    scale: { type: "vec2", default: [1, 1], min: 0.01, max: 10, step: 0.01, label: "Scale", description: "Scale about the pivot (x, y); 1 keeps the size." },
    uniformScale: { type: "bool", default: true, label: "Uniform Scale", description: "Scale x and y together, using the x value." },
    pivot: {
      description: "The point the rotation and scale turn about.",
      type: "string", default: "center", label: "Pivot", control: "select",
      options: [
        { value: "center", label: "Center" },
        { value: "top-left", label: "Top Left" },
        { value: "top-right", label: "Top Right" },
        { value: "bottom-left", label: "Bottom Left" },
        { value: "bottom-right", label: "Bottom Right" },
        { value: "custom", label: "Custom" },
      ],
    },
    customPivot: { type: "vec2", default: [0.5, 0.5], min: 0, max: 1, step: 0.01, label: "Custom Pivot", description: "Custom pivot as a fraction of the image (0..1, top-left origin)." },
    filter: {
      description: "Nearest keeps hard pixels; Bilinear smooths.",
      type: "string", default: "bilinear", label: "Filter", control: "select",
      options: [{ value: "nearest", label: "Nearest" }, { value: "bilinear", label: "Bilinear" }],
    },
    wrap: {
      description: "What shows outside the image: edge colour, tiling, mirrored tiling or transparency.",
      type: "string", default: "clamp", label: "Wrap Mode", control: "select",
      options: [
        { value: "clamp", label: "Clamp" },
        { value: "repeat", label: "Repeat" },
        { value: "mirror", label: "Mirror" },
        { value: "transparent", label: "Transparent" },
      ],
    },
  },
} as const satisfies NodeDefinition;

export const compositeDefinition = {
  apiVersion: 1,
  label: "Composite",
  description: "Blend image2 over image1.",
  category: "composite",
  tags: ["blend", "layer", "overlay", "multiply", "screen", "mask", "over"],
  icon: "Layers",
  runsOn: "portable",
  capabilities: ["assets"],
  inputs: {
    image1: { kind: "data", type: "image" },
    image2: { kind: "data", type: "image" },
    mask: { kind: "data", type: "image", description: "Optional: image2 only shows where the mask is bright and opaque." },
  },
  outputs: { image: { kind: "data", type: "image" } },
  props: {
    place: { type: "vec2", default: [0, 0], min: -16384, max: 16384, step: 1, label: "Place Offset", description: "Move image2 on the canvas by this many pixels, without a Transform node." },
    placeScale: { type: "float", default: 1, min: 0.01, max: 20, step: 0.01, label: "Place Scale", description: "Scale image2 about its centre on the canvas." },
    blendMode: {
      description: "How image2 combines with image1 (normal, multiply, screen, overlay and others).",
      type: "string", default: "multiply", label: "Blend Mode", control: "select",
      options: [
        { value: "normal", label: "Normal" },
        { value: "multiply", label: "Multiply" },
        { value: "screen", label: "Screen" },
        { value: "overlay", label: "Overlay" },
        { value: "darken", label: "Darken" },
        { value: "lighten", label: "Lighten" },
        { value: "color-dodge", label: "Color Dodge" },
        { value: "color-burn", label: "Color Burn" },
        { value: "hard-light", label: "Hard Light" },
        { value: "soft-light", label: "Soft Light" },
        { value: "difference", label: "Difference" },
        { value: "exclusion", label: "Exclusion" },
        { value: "add", label: "Add" },
        { value: "subtract", label: "Subtract" },
        { value: "divide", label: "Divide" },
        { value: "pin-light", label: "Pin Light" },
        { value: "vivid-light", label: "Vivid Light" },
        { value: "linear-dodge", label: "Linear Dodge" },
        { value: "linear-burn", label: "Linear Burn" },
      ],
    },
    opacity: { type: "float", default: 1, min: 0, max: 1, step: 0.01, label: "Opacity", description: "How strongly image2 is applied, 0..1." },
    outputResolution: {
      description: "Which input sets the output size, or a custom size.",
      type: "string", default: "input1", label: "Output Resolution", control: "select",
      options: [
        { value: "input1", label: "Use Input 1" },
        { value: "input2", label: "Use Input 2" },
        { value: "largest", label: "Largest Input" },
        { value: "smallest", label: "Smallest Input" },
        { value: "custom", label: "Custom" },
      ],
    },
    customResolution: { type: "vec2i", default: [512, 512], min: 1, max: 16384, label: "Resolution", description: "Output size in pixels when Output Resolution is Custom." },
    fitMode: {
      description: "How each input is fitted to the output size when sizes differ.",
      type: "string", default: "fill", label: "Fit Mode", control: "select",
      options: [
        { value: "fill", label: "Fill (Crop)" },
        { value: "fit", label: "Fit (Letterbox)" },
        { value: "stretch", label: "Stretch" },
        { value: "native", label: "Native (No Scale)" },
      ],
    },
  },
} as const satisfies NodeDefinition;

export const cropDefinition = {
  apiVersion: 1,
  label: "Crop",
  description: "Cut a rectangle out of an image (rect), or scale to cover a size and cut it around a focus point (cover).",
  category: "adjust",
  tags: ["cut", "trim", "frame", "aspect", "reframe", "focus"],
  icon: "Crop",
  runsOn: "portable",
  capabilities: ["assets"],
  inputs: { image: { kind: "data", type: "image" } },
  outputs: { image: { kind: "data", type: "image" } },
  props: {
    mode: {
      description: "Rectangle cuts exact source pixels; Cover a size scales to fill a size and cuts around the focus point.",
      type: "string", default: "rect", label: "Mode", control: "select",
      options: [{ value: "rect", label: "Rectangle" }, { value: "cover", label: "Cover a size" }],
    },
    units: {
      description: "rect mode: px reads rect in source pixels; fraction reads it as shares of the width and height (0 to 1), so one setting fits any image size.",
      type: "string", default: "px", label: "Units", control: "select",
      options: [{ value: "px", label: "Pixels" }, { value: "fraction", label: "Fraction" }],
    },
    rotate: { type: "float", default: 0, min: -180, max: 180, step: 0.1, label: "Straighten (degrees)", description: "Turn the image about its centre before cutting, to level a horizon (positive turns clockwise, like Transform). The corners it exposes mirror the edge. 0: no resampling." },
    rect: { type: "vec4", default: [0, 0, 512, 512], label: "Rect (x, y, w, h)", description: "rect mode: top-left origin, in source pixels or (units fraction) shares of the size; the output is w × h and anything outside the image is transparent." },
    size: { type: "vec2i", default: [1080, 1350], min: 1, max: 16384, label: "Size", description: "cover mode: the output size." },
    focus: { type: "vec2", default: [0.5, 0.5], min: 0, max: 1, step: 0.01, label: "Focus", description: "cover mode: which part of the image stays when the aspect differs (0..1)." },
  },
} as const satisfies NodeDefinition;

export const stackDefinition = {
  apiVersion: 1,
  label: "Stack",
  description: "Combine many images in one pass: blend modes (multiply, overprint, screen…) or exposure (mean, max, min, sum). Each layer can step along an offset for smears.",
  category: "composite",
  tags: ["blend", "long exposure", "layers", "mean", "average", "smear", "overprint"],
  icon: "Layers",
  runsOn: "portable",
  capabilities: ["assets"],
  inputs: {
    images: { kind: "data", type: "image", variadic: true },
    /** More layers after the wired ones: image values or project-relative paths. */
    list: { kind: "data", type: "array" },
  },
  outputs: { image: { kind: "data", type: "image" } },
  props: {
    mode: {
      description: "How layers combine: blend modes layer them in order; mean, max, min and sum treat them as exposures.",
      type: "string", default: "multiply", label: "Mode", control: "select",
      options: [
        { value: "normal", label: "Normal (over)" },
        { value: "multiply", label: "Multiply" },
        { value: "screen", label: "Screen" },
        { value: "overlay", label: "Overlay" },
        { value: "darken", label: "Darken" },
        { value: "lighten", label: "Lighten" },
        { value: "difference", label: "Difference" },
        { value: "add", label: "Add" },
        { value: "mean", label: "Mean (long exposure)" },
        { value: "max", label: "Max" },
        { value: "min", label: "Min" },
        { value: "sum", label: "Sum (exposure)" },
      ],
    },
    opacity: { type: "float", default: 1, min: 0, max: 1, step: 0.01, label: "Layer opacity", description: "Blend modes only: each layer lands at this opacity." },
    size: { type: "vec2i", default: [0, 0], min: 0, max: 16384, label: "Size", description: "0, 0: the first layer's size." },
    fitMode: {
      description: "How each layer is fitted to the output size when sizes differ.",
      type: "string", default: "fill", label: "Fit Mode", control: "select",
      options: [{ value: "fill", label: "Fill (Crop)" }, { value: "fit", label: "Fit (Letterbox)" }, { value: "stretch", label: "Stretch" }],
    },
    background: { type: "color", default: [1, 1, 1, 1], label: "Background", description: "Blend modes start from this colour; exposure modes ignore it." },
    step: { type: "vec2", default: [0, 0], min: -4096, max: 16384, step: 1, label: "Step per layer", description: "Layer n moves n × step pixels: a smear or long-exposure drag." },
  },
} as const satisfies NodeDefinition;

export const folderDefinition = {
  apiVersion: 1,
  label: "Folder",
  description: "Every file in a project folder that matches a pattern, in natural order (frame2 before frame10). Wire `list` into Stack or Contact Sheet.",
  category: "load",
  tags: ["directory", "glob", "batch", "frames", "files", "list"],
  icon: "Folder",
  runsOn: "portable",
  capabilities: ["assets"],
  inputs: {},
  outputs: {
    list: { kind: "data", type: "array" },
    count: { kind: "data", type: "int" },
  },
  props: {
    pattern: { type: "string", default: "assets/*.png", label: "Pattern", description: "A project-relative path; the last part may use * and ?. A folder outside the project works when cascade.json \"reads\" names it." },
    extensions: { type: "string", default: "", label: "Extensions", description: "Keep only these file types, comma-separated without dots (\"png,jpg,tif\"); case does not matter. Empty: every match." },
    limit: { type: "int", default: 0, min: 0, max: 100000, label: "Limit", description: "0: all of them." },
  },
} as const satisfies NodeDefinition;
