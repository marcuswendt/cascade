import type { AssetCapability, ImagePixels } from "@cascade/contracts";

import type { KernelOverrides } from "./kernelTypes.js";

/**
 * What a host that has a real image library (sharp, in `cascade run` and the
 * MCP) gives the image nodes beyond a canvas: formats a canvas cannot read
 * (TIFF, HEIC, AVIF), formats it cannot write (TIFF, with a dpi and an ICC
 * profile), and colour conversion through ICC profiles.
 *
 * It rides on the `assets` capability as an optional `codec` member, so a node
 * that needs it fails with one clear sentence on a host without it (Studio's
 * page) instead of producing a wrong file. Contracts do not name it yet: the
 * round lead promotes it to `AssetCapability` when it lands.
 */
export interface ImageCodec {
  /**
   * Any file sharp can read to 8-bit sRGB RGBA, unpremultiplied. EXIF
   * orientation is applied exactly once here (and nowhere else on this path),
   * and an embedded profile is converted to sRGB.
   */
  decode(bytes: Uint8Array): Promise<ImagePixels>;
  encode(pixels: ImagePixels, options: EncodeOptions): Promise<Uint8Array>;
  /** sRGB pixels through a profile and back: how the image looks in that space. */
  softProof(pixels: ImagePixels, options: SoftProofOptions): Promise<ImagePixels>;
  /** Faster pixel kernels this host can offer (libvips); see `kernelTypes.ts`. Anything missing runs as JS. */
  readonly kernels?: KernelOverrides;
}

export type EncodeFormat = "png" | "jpeg" | "webp" | "tiff" | "avif";
export type IccProfile = "none" | "srgb" | "adobe-rgb" | "p3" | "cmyk";

export interface EncodeOptions {
  readonly format: EncodeFormat;
  /** 1 to 100; ignored for png and lossless tiff. */
  readonly quality: number;
  /** Pixels per inch written to the file; 0 writes none. */
  readonly dpi: number;
  /** `none` writes no profile. Anything else converts from sRGB and embeds the profile. */
  readonly profile: IccProfile;
  /** Drop alpha (flatten on white) for formats and uses that cannot carry it. */
  readonly flatten: boolean;
  /** PNG zlib effort, 0 to 9. */
  readonly compression: number;
  /** JPEG only: the slow mozjpeg encoder (about 14 times the time for a file 1 to 3 percent smaller). Off by default. */
  readonly optimise?: boolean;
}

export interface SoftProofOptions {
  /** A built-in profile name or a `.icc` path the host can read. */
  readonly profile: IccProfile | string;
}

/** The host's codec, or a sentence saying what is missing. */
export function codecOf(assets: AssetCapability, need: string): ImageCodec {
  const codec = (assets as AssetCapability & { codec?: ImageCodec }).codec;
  if (!codec) throw new Error(`${need}: this host has no image codec (headless \`cascade run\` and the MCP do; Studio's page does not)`);
  return codec;
}

/** Stored bytes a canvas cannot decode but sharp can: TIFF, and the HEIF family (HEIC, AVIF). */
export function needsCodec(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  const tiffLittle = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00;
  const tiffBig = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a;
  if (tiffLittle || tiffBig) return true;
  const ftyp = bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70;
  if (!ftyp) return false;
  const brand = String.fromCharCode(bytes[8]!, bytes[9]!, bytes[10]!, bytes[11]!);
  return ["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1", "avif", "avis"].includes(brand);
}
