/** YUV made with the BT.709 matrix, video range. Left to itself ffmpeg uses BT.601 and says nothing, and HD players read BT.709. */
export const TO_BT709 = "scale=out_color_matrix=bt709:out_range=tv";

/** The last filters of every film made from RGB frames (the CLI's and the video nodes'): the pixels, then tags that say what they are. The transfer is sRGB, as the frames are: tagged BT.709, Apple players lift the dark tones. */
export const rgbToFilm = (pixelFormat: string): string =>
  `${TO_BT709},format=${pixelFormat},setparams=color_primaries=bt709:color_trc=iec61966-2-1:colorspace=bt709:range=tv`;
