import type { NodeDefinition } from "@cascade/contracts";

/**
 * Round 3's general image nodes (Wave 3): export, tone, mask, vignette, frame
 * and colour conversion. Same shape as `definitions.ts`: literal and small,
 * bodies load behind a dynamic import (`index.ts`).
 */

export const exportBatchDefinition = {
  apiVersion: 1,
  label: "Export Batch",
  category: "export",
  tags: ["export", "save", "batch", "png", "jpeg", "tiff", "webp", "dpi", "icc", "print"],
  description:
    "Write many images to files with a name pattern, a format, a dpi and an ICC profile tag. Wire images in, or a list (Folder). Files land in `folder`, which must be .cascade-cache/ or a folder cascade.json \"writes\" declares (e.g. renders). Headless hosts only.",
  icon: "Download",
  runsOn: "server",
  capabilities: ["assets", "files"],
  inputs: {
    images: { kind: "data", type: "image", variadic: true },
    list: { kind: "data", type: "array", description: "More images after the wired ones: image values or project-relative paths." },
    label: { kind: "data", type: "string", description: "A name for {label} in the pattern, e.g. a Look's name, so a loop over frames writes one named file per frame." },
  },
  outputs: {
    list: { kind: "data", type: "array", description: "The project paths written, in order." },
    count: { kind: "data", type: "int" },
  },
  props: {
    folder: { type: "string", default: ".cascade-cache/export", label: "Folder", description: "Where files go: .cascade-cache/… or a folder declared in cascade.json \"writes\"." },
    pattern: {
      type: "string", default: "{name}", label: "Name pattern",
      description: "File name without extension. {name}: the source file's name (or the node id and number for a generated image); {label}: the label input (else the same as {name}); {n}: 1-based number, {n:3} zero-padded to 3; {format}: the extension.",
    },
    format: {
      type: "string", default: "png", label: "Format", control: "select",
      description: "File format of every image written; also the file extension.",
      options: [
        { value: "png", label: "PNG" },
        { value: "jpeg", label: "JPEG" },
        { value: "webp", label: "WebP" },
        { value: "tiff", label: "TIFF (LZW)" },
        { value: "avif", label: "AVIF" },
      ],
    },
    quality: { type: "int", default: 90, min: 1, max: 100, label: "Quality", description: "JPEG, WebP and AVIF. PNG and TIFF are lossless." },
    dpi: { type: "int", default: 0, min: 0, max: 4800, label: "DPI", description: "Pixels per inch written into the file (print size = pixels / dpi). 0: none." },
    icc: {
      type: "string", default: "none", label: "ICC profile", control: "select",
      description: "none writes no profile. Others convert from sRGB into that space and embed its profile.",
      options: [
        { value: "none", label: "None" },
        { value: "srgb", label: "sRGB" },
        { value: "adobe-rgb", label: "Adobe RGB (1998)" },
        { value: "p3", label: "Display P3" },
        { value: "cmyk", label: "CMYK (generic)" },
      ],
    },
    flatten: { type: "bool", default: false, label: "Flatten on white", description: "Drop transparency. JPEG always flattens." },
    compression: { type: "int", default: 6, min: 0, max: 9, label: "PNG compression", description: "0 fastest, 9 smallest." },
    optimise: { type: "bool", default: false, label: "Optimise JPEG", description: "JPEG only: the slow mozjpeg encoder, a file 1 to 3 percent smaller for about 14 times the time. Off: plain libjpeg." },
  },
} as const satisfies NodeDefinition;

const channelOptions = [
  { value: "rgb", label: "RGB (all)" },
  { value: "r", label: "Red" },
  { value: "g", label: "Green" },
  { value: "b", label: "Blue" },
];

export const levelsDefinition = {
  apiVersion: 1,
  label: "Levels",
  category: "adjust",
  tags: ["levels", "tone", "gamma", "black point", "white point", "contrast", "brightness", "brighter", "darker", "exposure"],
  description: "Black point, white point and gamma, then an output range, on all colour channels or one. Alpha is untouched.",
  icon: "SlidersHorizontal",
  runsOn: "portable",
  capabilities: ["assets"],
  inputs: { image: { kind: "data", type: "image" } },
  outputs: { image: { kind: "data", type: "image" } },
  props: {
    channel: { type: "string", default: "rgb", label: "Channel", control: "select", options: channelOptions, description: "Adjust all colour channels together, or only red, green or blue." },
    inBlack: { type: "float", default: 0, min: 0, max: 1, step: 0.005, label: "Input black", description: "Values at or below this become black." },
    inWhite: { type: "float", default: 1, min: 0, max: 1, step: 0.005, label: "Input white", description: "Values at or above this become white." },
    gamma: { type: "float", default: 1, min: 0.1, max: 10, step: 0.01, label: "Gamma", description: "Above 1 lightens the midtones, below 1 darkens them." },
    outBlack: { type: "float", default: 0, min: 0, max: 1, step: 0.005, label: "Output black", description: "The value black maps to; raise it to lift the shadows." },
    outWhite: { type: "float", default: 1, min: 0, max: 1, step: 0.005, label: "Output white", description: "The value white maps to; lower it to dull the highlights." },
  },
} as const satisfies NodeDefinition;

export const curvesDefinition = {
  apiVersion: 1,
  label: "Curves",
  category: "adjust",
  tags: ["curves", "tone", "contrast", "spline", "channel", "brightness", "brighter", "darker", "grade"],
  description: "A smooth tone curve through control points, on all channels (master) and each of red, green and blue. Alpha is untouched.",
  icon: "Spline",
  runsOn: "portable",
  capabilities: ["assets"],
  inputs: { image: { kind: "data", type: "image" } },
  outputs: { image: { kind: "data", type: "image" } },
  props: {
    master: {
      type: "array", default: [[0, 0], [1, 1]], label: "Master",
      description: "[x, y] points in 0..1, input to output, for example [[0,0],[0.25,0.18],[0.75,0.84],[1,1]]. A monotone spline passes through them.",
    },
    red: { type: "array", default: [[0, 0], [1, 1]], label: "Red", description: "As master, for the red channel only." },
    green: { type: "array", default: [[0, 0], [1, 1]], label: "Green", description: "As master, for the green channel only." },
    blue: { type: "array", default: [[0, 0], [1, 1]], label: "Blue", description: "As master, for the blue channel only." },
  },
} as const satisfies NodeDefinition;

export const maskDefinition = {
  apiVersion: 1,
  label: "Mask",
  category: "mask",
  tags: ["mask", "matte", "luminance", "chroma key", "colour key", "rect", "ellipse", "feather", "cutout", "cut out", "remove background", "green screen", "select a colour"],
  description:
    "Make a mask from luminance, a colour key, or a rectangle or ellipse, with a feather. Output is a grey image (white shows) to wire into Composite's mask, or, with cutout, the input with the mask as its alpha.",
  icon: "VenetianMask",
  runsOn: "portable",
  capabilities: ["assets"],
  inputs: { image: { kind: "data", type: "image", description: "Needed by luminance and colour key; shapes use it only for the size." } },
  outputs: { image: { kind: "data", type: "image" } },
  props: {
    mode: {
      type: "string", default: "luminance", label: "Mode", control: "select",
      description: "What the mask is made from: the image's brightness, a key colour, or a rectangle or ellipse.",
      options: [
        { value: "luminance", label: "Luminance" },
        { value: "color-key", label: "Colour key" },
        { value: "rect", label: "Rectangle" },
        { value: "ellipse", label: "Ellipse" },
      ],
    },
    low: { type: "float", default: 0.2, min: 0, max: 1, step: 0.005, label: "Low", description: "Luminance: at or below this the mask is 0." },
    high: { type: "float", default: 0.8, min: 0, max: 1, step: 0.005, label: "High", description: "Luminance: at or above this the mask is 1." },
    keyColor: { type: "color", default: [0, 1, 0, 1], label: "Key colour", description: "Colour key: the colour to key out (green screen)." },
    tolerance: { type: "float", default: 0.25, min: 0, max: 1.5, step: 0.005, label: "Tolerance", description: "Colour key: distance in RGB (0 to ~1.7) fully keyed out." },
    softness: { type: "float", default: 0.1, min: 0, max: 1.5, step: 0.005, label: "Softness", description: "Colour key: extra distance over which the key fades in." },
    shape: { type: "vec4", default: [0.1, 0.1, 0.8, 0.8], label: "Shape (x, y, w, h)", description: "Rectangle and ellipse: left, top, width and height as fractions of the image (0..1)." },
    size: { type: "vec2i", default: [1080, 1350], min: 1, max: 16384, label: "Size", description: "Shapes with no image wired: the mask's size." },
    feather: { type: "float", default: 0, min: 0, max: 500, step: 0.5, label: "Feather", description: "Gaussian softening of the mask edge, in pixels." },
    invert: { type: "bool", default: false, label: "Invert", description: "Swap shown and hidden: white becomes black." },
    cutout: { type: "bool", default: false, label: "Cutout", description: "Output the input with the mask multiplied into its alpha, not the grey mask." },
  },
} as const satisfies NodeDefinition;

export const vignetteDefinition = {
  apiVersion: 1,
  label: "Vignette",
  category: "adjust",
  tags: ["vignette", "darken edges", "falloff", "lens", "corners"],
  description: "Darken (or tint) the edges of an image with a smooth elliptical falloff.",
  icon: "Circle",
  runsOn: "portable",
  capabilities: ["assets"],
  inputs: { image: { kind: "data", type: "image" } },
  outputs: { image: { kind: "data", type: "image" } },
  props: {
    strength: { type: "float", default: 0.5, min: 0, max: 1, step: 0.01, label: "Strength", description: "How far the corners go toward the colour: 0 none, 1 fully." },
    radius: { type: "float", default: 0.6, min: 0, max: 1.5, step: 0.01, label: "Radius", description: "Where the falloff starts, as a fraction of the distance from the centre to a corner." },
    softness: { type: "float", default: 0.5, min: 0.01, max: 1.5, step: 0.01, label: "Softness", description: "How long the falloff is, in the same units." },
    roundness: { type: "float", default: 0, min: 0, max: 1, step: 0.01, label: "Roundness", description: "0 follows the image's aspect ratio, 1 is a circle." },
    center: { type: "vec2", default: [0.5, 0.5], min: 0, max: 1, step: 0.01, label: "Centre", description: "Fractions of the width and height." },
    color: { type: "color", default: [0, 0, 0, 1], label: "Colour", description: "What the edges go toward; white gives a light vignette." },
  },
} as const satisfies NodeDefinition;

export const frameDefinition = {
  apiVersion: 1,
  label: "Frame",
  category: "layout",
  tags: ["border", "frame", "mat", "bleed", "crop marks", "print", "margin"],
  description:
    "Put an image on a mat, extend a bleed around the trim, and add crop marks in a slug: a print-ready border. The image keeps its pixels; the canvas grows.",
  icon: "Frame",
  runsOn: "portable",
  capabilities: ["assets"],
  inputs: { image: { kind: "data", type: "image" } },
  outputs: { image: { kind: "data", type: "image" } },
  props: {
    mat: { type: "int", default: 0, min: 0, max: 8192, label: "Mat", description: "Pixels of mat colour around the image, inside the trim." },
    matColor: { type: "color", default: [1, 1, 1, 1], label: "Mat colour", description: "Colour of the mat and the bleed." },
    bleed: { type: "int", default: 0, min: 0, max: 1024, label: "Bleed", description: "Pixels of mat colour beyond the trim edge, to be cut off." },
    cropMarks: { type: "bool", default: false, label: "Crop marks", description: "Draw marks at the four trim corners, outside the bleed." },
    markLength: { type: "int", default: 24, min: 2, max: 1024, label: "Mark length", description: "Length of each crop mark, in pixels." },
    markOffset: { type: "int", default: 0, min: 0, max: 1024, label: "Mark offset", description: "Gap between the trim edge and the start of a mark. At least the bleed is used." },
    markWeight: { type: "int", default: 1, min: 1, max: 32, label: "Mark weight", description: "Line thickness of each crop mark, in pixels." },
    markColor: { type: "color", default: [0, 0, 0, 1], label: "Mark colour", description: "Colour of the crop marks." },
    slugColor: { type: "color", default: [1, 1, 1, 1], label: "Slug colour", description: "The paper outside the bleed, where the marks sit." },
  },
} as const satisfies NodeDefinition;

export const iccProofDefinition = {
  apiVersion: 1,
  label: "ICC Soft Proof",
  category: "adjust",
  tags: ["icc", "colour management", "cmyk", "soft proof", "gamut", "print", "adobe rgb"],
  description:
    "Preview an image in a print or wide-gamut space: sRGB pixels go through the profile and come back as sRGB, so gamut clipping and dull CMYK show on screen. Embedding a profile in a file is Export Batch's icc. Headless hosts only.",
  icon: "Printer",
  runsOn: "portable",
  capabilities: ["assets"],
  inputs: { image: { kind: "data", type: "image" } },
  outputs: { image: { kind: "data", type: "image" } },
  props: {
    profile: {
      type: "string", default: "cmyk", label: "Profile", control: "select",
      description: "The space to proof in.",
      options: [
        { value: "cmyk", label: "CMYK (generic)" },
        { value: "adobe-rgb", label: "Adobe RGB (1998)" },
        { value: "p3", label: "Display P3" },
        { value: "srgb", label: "sRGB" },
      ],
    },
  },
} as const satisfies NodeDefinition;
