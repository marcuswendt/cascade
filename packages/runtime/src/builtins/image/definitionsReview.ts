import type { NodeDefinition } from "@cascade/contracts";

/**
 * Checking an output without opening it: `Measure` reads numbers out of an
 * image and `Diff` compares two images or a run of frames. Same shape as the
 * other image definitions: literal and small, bodies in `measure.ts` and
 * `diff.ts` load behind a dynamic import (`index.ts`). Both are analysis nodes
 * whose answer is a bundle an agent or an `assert` node can read, so nobody
 * decodes the PNG in a script to find out whether the render came out right.
 */

export const measureDefinition = {
  apiVersion: 1,
  label: "Measure",
  category: "analysis",
  tags: ["measure", "analyse", "statistics", "histogram", "bounding box", "bbox", "alpha area", "ink area", "profile", "edge", "mean", "check output", "assert", "average colour"],
  description:
    "Read numbers out of an image: mean, standard deviation, min and max per channel, a histogram, the bounding box and area of what is not background (or not transparent), row or column profiles over a band, and edge positions along one row or column. One bundle out, so a graph, an assert or an agent checks a render without opening it.",
  icon: "Ruler",
  runsOn: "portable",
  capabilities: ["assets"],
  inputs: { image: { kind: "data", type: "image" } },
  outputs: {
    bundle: { kind: "data", type: "object", description: "Everything measured: size, channels (r, g, b, a, luma with mean, std, min, max on 0..1), histogram, foreground (count, fraction, bbox), profile and edges when asked for." },
    mean: { kind: "data", type: "float", description: "Mean brightness (Rec. 709 luma, 0..1)." },
    area: { kind: "data", type: "float", description: "Fraction of pixels that are foreground (not transparent, or not background), 0..1." },
    bbox: { kind: "data", type: "array", description: "Bounding box of the foreground as [x0, y0, x1, y1] with x1 and y1 exclusive; empty when there is no foreground." },
  },
  props: {
    foreground: {
      type: "string", default: "auto", label: "Foreground", control: "select",
      description: "What counts as foreground for the bounding box and area. alpha: pixels with alpha above the threshold. background: pixels that differ from the background colour. auto: alpha when the image has any transparency, else background.",
      options: [{ value: "auto", label: "Auto" }, { value: "alpha", label: "Alpha" }, { value: "background", label: "Not background" }],
    },
    background: { type: "color", default: [1, 1, 1, 1], label: "Background", description: "The colour that is not foreground in `background` mode (RGBA, 0..1): white for dark ink on paper, black for light on dark." },
    tolerance: { type: "float", default: 0.05, min: 0, max: 1, step: 0.01, label: "Tolerance", description: "Largest per-channel distance from the background that still counts as background (0..1)." },
    alphaThreshold: { type: "float", default: 0.5, min: 0, max: 1, step: 0.01, label: "Alpha threshold", description: "Alpha above this is foreground in `alpha` mode (0..1)." },
    bins: { type: "int", default: 16, min: 0, max: 256, label: "Histogram bins", description: "Histogram bins per channel over 0..1; 0 leaves the histogram out." },
    profile: {
      type: "string", default: "none", label: "Profile", control: "select",
      description: "rows: for each row, the mean brightness and foreground fraction across the band of columns. columns: the same for each column across a band of rows. A stem width, a horizon row or a column of ink is read from it.",
      options: [{ value: "none", label: "None" }, { value: "rows", label: "Rows" }, { value: "columns", label: "Columns" }],
    },
    band: { type: "vec2", default: [0, 1], min: 0, max: 1, step: 0.01, label: "Band", description: "The part of the other axis the profile covers, as fractions from the start (0) to the end (1)." },
    edgeAxis: {
      type: "string", default: "none", label: "Edge axis", control: "select",
      description: "row: walk along one row and list where brightness steps. column: walk down one column.",
      options: [{ value: "none", label: "None" }, { value: "row", label: "Along a row" }, { value: "column", label: "Down a column" }],
    },
    edgeAt: { type: "float", default: 0.5, min: 0, max: 1, step: 0.001, label: "Edge line", description: "Which row (edge axis row) or column (edge axis column) to walk, as a fraction of the height or width." },
    edgeThreshold: { type: "float", default: 0.1, min: 0, max: 1, step: 0.01, label: "Edge threshold", description: "Smallest brightness step between neighbouring pixels that is reported as an edge (0..1)." },
  },
} as const satisfies NodeDefinition;

export const diffDefinition = {
  apiVersion: 1,
  label: "Diff",
  category: "analysis",
  tags: ["diff", "difference", "compare", "side by side", "score", "psnr", "ssim", "heatmap", "changed frames", "regression", "same pixels", "assert", "changed", "before and after"],
  description:
    "Compare two images (a and b) or, with a list of frames, find which frames changed from the one before. Scores: mean absolute difference, PSNR and SSIM on brightness; a heatmap image shows where the difference is. Identical images score 0 and 100 dB.",
  icon: "Diff",
  runsOn: "portable",
  capabilities: ["assets"],
  inputs: {
    a: { kind: "data", type: "image", description: "The reference image." },
    b: { kind: "data", type: "image", description: "The image compared to it; the same size as a." },
    list: { kind: "data", type: "array", description: "Frames in order, as image values or project-relative paths (a Folder's list): each is compared to the one before. Used when a and b are not wired." },
  },
  outputs: {
    score: { kind: "data", type: "float", description: "The chosen metric for a against b: 0 for mean absolute difference (lower is closer), dB for PSNR, 0..1 for SSIM (higher is closer)." },
    heatmap: { kind: "data", type: "image", description: "Where a and b differ: black is the same, then red to yellow to white as it grows. Not set for a list." },
    report: { kind: "data", type: "object", description: "mae (0..1), mse, psnr (dB, capped at 100), ssim, changedFraction and the size compared; for a list, the same per frame step." },
    changed: { kind: "data", type: "array", description: "For a list: the 0-based indices of frames that differ from the previous frame by more than the threshold." },
  },
  props: {
    metric: {
      type: "string", default: "mae", label: "Score", control: "select",
      description: "Which metric the `score` output carries; the report always holds all three.",
      options: [{ value: "mae", label: "Mean absolute difference" }, { value: "psnr", label: "PSNR" }, { value: "ssim", label: "SSIM" }],
    },
    threshold: { type: "float", default: 0.002, min: 0, max: 1, step: 0.001, label: "Changed above", description: "Mean absolute difference (0..1) above which a frame counts as changed, and a pixel counts in `changedFraction`." },
    gain: { type: "float", default: 4, min: 0.1, max: 64, step: 0.1, label: "Heatmap gain", description: "How much the difference is amplified in the heatmap, so a small change is visible." },
  },
} as const satisfies NodeDefinition;
