import type { NodeDefinition } from "@cascade/contracts";

/**
 * Channel and mask plumbing (round 4): split an image into grey channels, merge
 * grey channels back, invert, and feather a mask or a cutout's edge. Same shape
 * as `definitionsLibrary.ts`: literal and small, bodies in `channels.ts` load
 * behind a dynamic import (`index.ts`). Making a mask from luminance or a colour
 * key is `cascade.image.Mask`; using one is `cascade.image.Composite`'s `mask`.
 */

export const splitChannelsDefinition = {
  apiVersion: 1,
  label: "Split Channels",
  category: "mask",
  tags: ["channels", "split", "red", "green", "blue", "alpha", "luma", "matte", "extract"],
  description:
    "Split an image into grey images: red, green, blue, alpha and luma (Rec. 709 brightness). Each output is white where the channel is full, so it wires straight into Composite's mask, a Levels or a Merge Channels.",
  icon: "Split",
  runsOn: "portable",
  capabilities: ["assets"],
  inputs: { image: { kind: "data", type: "image" } },
  outputs: {
    red: { kind: "data", type: "image", description: "The red channel as an opaque grey image." },
    green: { kind: "data", type: "image", description: "The green channel as an opaque grey image." },
    blue: { kind: "data", type: "image", description: "The blue channel as an opaque grey image." },
    alpha: { kind: "data", type: "image", description: "The alpha channel as an opaque grey image: white is opaque. An image with no transparency gives white." },
    luma: { kind: "data", type: "image", description: "Brightness (0.2126 R + 0.7152 G + 0.0722 B) as an opaque grey image; alpha is not applied." },
  },
  props: {},
} as const satisfies NodeDefinition;

export const mergeChannelsDefinition = {
  apiVersion: 1,
  label: "Merge Channels",
  category: "mask",
  tags: ["channels", "merge", "combine", "red", "green", "blue", "alpha", "set alpha", "matte", "mask in"],
  description:
    "Build an image from grey images, one per channel: red, green, blue and alpha. A channel with nothing wired comes from the base image, or from the fill colour when there is no base. Wire a mask into alpha with a base image to cut the base out by the mask.",
  icon: "Combine",
  runsOn: "portable",
  capabilities: ["assets"],
  inputs: {
    image: { kind: "data", type: "image", description: "Optional base: any channel with nothing wired is taken from it. It also sets the output size." },
    red: { kind: "data", type: "image", description: "Optional: its brightness becomes the red channel." },
    green: { kind: "data", type: "image", description: "Optional: its brightness becomes the green channel." },
    blue: { kind: "data", type: "image", description: "Optional: its brightness becomes the blue channel." },
    alpha: { kind: "data", type: "image", description: "Optional: its brightness becomes the alpha channel (white opaque), for example a Mask output." },
  },
  outputs: { image: { kind: "data", type: "image" } },
  props: {
    fill: { type: "color", default: [0, 0, 0, 1], label: "Fill", description: "The value of a channel that has nothing wired and no base image (RGBA, 0..1). The default is opaque black." },
    fit: {
      type: "string", default: "stretch", label: "Fit", control: "select",
      description: "How a channel image of another size is fitted to the output size.",
      options: [
        { value: "stretch", label: "Stretch" },
        { value: "fill", label: "Fill (crop)" },
        { value: "fit", label: "Fit (letterbox)" },
      ],
    },
  },
} as const satisfies NodeDefinition;

export const invertDefinition = {
  apiVersion: 1,
  label: "Invert",
  category: "adjust",
  tags: ["invert", "negative", "flip tones", "reverse", "mask", "alpha"],
  description:
    "Invert the tones of an image (white becomes black): the colour channels, the alpha channel, or all four. Invert a grey mask to swap shown and hidden. Alpha is left alone unless you choose it.",
  icon: "Contrast",
  runsOn: "portable",
  capabilities: ["assets"],
  inputs: { image: { kind: "data", type: "image" } },
  outputs: { image: { kind: "data", type: "image" } },
  props: {
    channels: {
      type: "string", default: "rgb", label: "Channels", control: "select",
      description: "What to invert: the colour channels, the alpha channel (a cutout's opposite), or both.",
      options: [
        { value: "rgb", label: "Colour" },
        { value: "alpha", label: "Alpha" },
        { value: "rgba", label: "Colour and alpha" },
      ],
    },
  },
} as const satisfies NodeDefinition;

export const featherDefinition = {
  apiVersion: 1,
  label: "Feather",
  category: "mask",
  tags: ["feather", "soften", "blur", "mask", "edge", "alpha", "cutout", "gaussian"],
  description:
    "Soften the edge of a mask (a grey image) or of a cutout's alpha with a Gaussian blur of any size, up to 500 pixels. Mask's own feather prop does the same while a mask is being made; this works on one that already exists.",
  icon: "Blend",
  runsOn: "portable",
  capabilities: ["assets"],
  inputs: { image: { kind: "data", type: "image", description: "A grey mask, or a cutout with transparency." } },
  outputs: { image: { kind: "data", type: "image" } },
  props: {
    radius: { type: "float", default: 8, min: 0, max: 500, step: 0.5, label: "Radius", description: "Softening distance in pixels; 0 passes the image through." },
    target: {
      type: "string", default: "image", label: "Soften", control: "select",
      description: "The whole image (for a grey mask), or only its alpha channel so a cutout's colours stay sharp.",
      options: [
        { value: "image", label: "Whole image (mask)" },
        { value: "alpha", label: "Alpha only (cutout)" },
      ],
    },
  },
} as const satisfies NodeDefinition;
