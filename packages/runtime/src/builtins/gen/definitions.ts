import type { NodeDefinition } from "@cascade/contracts";

/**
 * `cascade.gen.*` (optional library, declare "gen" in cascade.json): outside
 * generators. `Model` is one approval-gated paid model call; `Blender` runs a
 * `.blend` or a script headless. Both are server nodes (they reach the network,
 * the files and the shell), and both say what they would do before they do it.
 */

export const modelDefinition = {
  apiVersion: 1,
  label: "Model",
  description:
    "One paid model call (fal, Gemini, Magnific or Topaz) behind a switch and an approval code. Off by default: it reports the provider, model, cost estimate and the approval code to pass, and calls nothing. Results are cached by input content and settings, so a re-cook is free. The mock provider never leaves the machine (for tests and dry runs).",
  category: "data",
  tags: ["model", "ai", "generate", "generative", "fal", "gemini", "nano banana", "magnific", "topaz", "upscale", "video model", "paid", "approval", "cost", "image to video", "world model", "prompt", "text to image"],
  icon: "Sparkles",
  runsOn: "server",
  capabilities: ["files", "assets"],
  ioBound: true,
  inputs: {
    images: { kind: "data", type: "image", variadic: true, description: "Images sent with the call (fal: the first becomes image_url; Gemini: inline parts; Magnific and Topaz: the image to upscale). Their bytes are part of the cache key." },
  },
  outputs: {
    report: { kind: "data", type: "string", description: "What would run or did run: provider, model, cost estimate, cache line and the approval code a paid call needs." },
    code: { kind: "data", type: "string", description: "The approval code for exactly this call. Pass it in `approve` and switch `enabled` on." },
    called: { kind: "data", type: "bool", description: "True only when this cook reached the provider." },
    result: { kind: "data", type: "object", description: "The provider's response (media urls, text), without secrets." },
    files: { kind: "data", type: "array", description: "Project paths of the media the call produced, in order." },
    cache: { kind: "data", type: "object", description: "state (hit, computed, unapproved, off), key, estimateUsd, provider, model." },
  },
  props: {
    provider: {
      type: "string", default: "mock", label: "Provider", control: "select",
      description: "Which service. mock answers locally; the others cost money and need their key (FAL_KEY, GOOGLE_API_KEY or GEMINI_API_KEY, MAGNIFIC_KEY, TOPAZ_API_KEY) in the environment or an .env.",
      options: [
        { value: "mock", label: "Mock (free, local)" }, { value: "fal", label: "fal" }, { value: "gemini", label: "Gemini" },
        { value: "magnific", label: "Magnific" }, { value: "topaz", label: "Topaz" },
      ],
    },
    model: { type: "string", default: "", label: "Model", description: "fal: the endpoint (minimax/h3-max/camera-controls). Gemini: the model id (gemini-2.5-flash-image). Topaz: an enhance model name or empty. Magnific: not used." },
    inputs: { type: "object", default: {}, label: "Inputs", description: "Named inputs for the call: { prompt: \"...\" }. Merged into the request body; part of the cache key." },
    params: { type: "object", default: {}, label: "Params", description: "Settings for the call: { duration: 6, resolution: \"768P\" } for fal, { scale_factor: \"2x\" } for Magnific, { output_width, output_height } for Topaz. Part of the cache key." },
    estimateUsd: { type: "float", default: 0, min: 0, max: 1000, step: 0.01, label: "Cost estimate override (USD)", description: "When the built-in estimate is unknown or stale, say what you expect to spend. 0 uses the built-in estimate." },
    enabled: { type: "bool", default: false, label: "Enabled (paid call)", description: "Master switch. Off: report only, no call, no cost." },
    approve: { type: "string", default: "", label: "Approval code", description: "Paste the code from the report. The call runs only when enabled is on and this matches the code for this exact call." },
    cacheMode: {
      type: "string", default: "auto", label: "Cache", control: "select",
      description: "auto reads the cached result or makes it; read-only never calls and errors when nothing is cached; rebuild calls again (the new result replaces the old).",
      options: [{ value: "auto", label: "Auto" }, { value: "read-only", label: "Read only" }, { value: "rebuild", label: "Rebuild" }],
    },
    folder: { type: "string", default: ".cascade-cache/gen", label: "Media folder", description: "Where downloaded media goes: .cascade-cache/… or a folder cascade.json \"writes\" declares." },
    timeout: { type: "int", default: 900, min: 10, max: 7200, step: 10, label: "Timeout (s)", description: "Longest wait for a queued job." },
    mockLatencyMs: { type: "int", default: 0, min: 0, max: 60000, step: 100, label: "Mock latency (ms)", description: "Mock provider only: wait this long before answering, to test how model calls overlap. 0 answers at once. Paid providers ignore it." },
  },
} as const satisfies NodeDefinition;

export const blenderDefinition = {
  apiVersion: 1,
  label: "Blender",
  description:
    "Render with Blender headless: a .blend file, or a Python script that builds the scene, with parameters, a frame range, and a still or a frame sequence out. Needs cascade.json `commands` { \"blender\": \"blender\" } (or the app path on macOS) and a `writes` folder for the output.",
  category: "data",
  tags: ["blender", "render", "3d", "bpy", "cycles", "eevee", "still", "frames", "frame sequence", "blend", "script", "headless", "turntable"],
  icon: "Box",
  runsOn: "server",
  capabilities: ["files", "shell", "assets"],
  inputs: {},
  outputs: {
    image: { kind: "data", type: "image", description: "The still, or the first frame of a range." },
    path: { kind: "data", type: "string", description: "Project path of the still, or of the first frame." },
    files: { kind: "data", type: "array", description: "Project paths of every frame written." },
    report: { kind: "data", type: "string", description: "The command that ran, the frames and the time." },
  },
  props: {
    blend: { type: "string", default: "", label: ".blend file", description: "Project path of a .blend to open. Empty starts from Blender's default scene (cube, camera, light) when a script is given." },
    script: { type: "string", default: "", label: "Python script", description: "Project path of a .py run inside Blender after the file loads. It reads parameters with cascade_params() (a dict) and builds or edits the scene; the node does the render." },
    code: { type: "string", default: "", label: "Inline Python", description: "Python source run like `script` (use when there is no file). cascade_params() is defined before it runs.", control: "textarea" },
    params: { type: "object", default: {}, label: "Parameters", description: "JSON handed to the script as cascade_params(). Part of what the node reports." },
    frame: { type: "int", default: 1, min: 0, max: 100000, step: 1, label: "Frame", description: "The frame for a still." },
    frameStart: { type: "int", default: 0, min: 0, max: 100000, step: 1, label: "Start frame", description: "With End frame above Start, renders that range instead of a still. 0 on both: a still at Frame." },
    frameEnd: { type: "int", default: 0, min: 0, max: 100000, step: 1, label: "End frame", description: "Last frame of a range." },
    engine: {
      type: "string", default: "", label: "Engine", control: "select",
      description: "Empty keeps the file's own engine. Cycles is slow to start; Workbench is the fast preview.",
      options: [{ value: "", label: "File's own" }, { value: "BLENDER_EEVEE_NEXT", label: "EEVEE" }, { value: "BLENDER_WORKBENCH", label: "Workbench" }, { value: "CYCLES", label: "Cycles" }],
    },
    width: { type: "int", default: 0, min: 0, max: 16384, step: 1, label: "Width", description: "Render width in pixels. 0 keeps the file's." },
    height: { type: "int", default: 0, min: 0, max: 16384, step: 1, label: "Height", description: "Render height in pixels. 0 keeps the file's." },
    format: {
      type: "string", default: "PNG", label: "Format", control: "select",
      description: "Image format of the output.",
      options: [{ value: "PNG", label: "PNG" }, { value: "JPEG", label: "JPEG" }, { value: "OPEN_EXR", label: "OpenEXR" }, { value: "TIFF", label: "TIFF" }],
    },
    folder: { type: "string", default: ".cascade-cache/gen/blender", label: "Folder", description: "Where frames go: .cascade-cache/… or a folder cascade.json \"writes\" declares." },
    name: { type: "string", default: "render", label: "Name", description: "File name stem. A still is <name>.png; a range is <name>_0001.png and on." },
    command: { type: "string", default: "blender", label: "Command alias", description: "The alias under cascade.json \"commands\". Point it at `blender` on PATH or at /Applications/Blender.app/Contents/MacOS/Blender." },
    timeout: { type: "int", default: 600, min: 5, max: 3600, step: 5, label: "Timeout (s)", description: "Longest Blender may run (the shell caps it at 600)." },
  },
} as const satisfies NodeDefinition;
