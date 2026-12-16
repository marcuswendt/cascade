/**
 * A band kernel: a pure function from props to the pixels of some rows of an
 * image. See `pool.ts` for how one is run on worker threads.
 *
 * It must be pure (same task, same bytes: no clock, no random, no I/O, no
 * module state that outlives a call), because the same rows are computed on
 * the main thread, on one worker or on eight, and the output is held to be
 * byte-identical.
 */
export interface BandTask<P = unknown> {
  readonly props: P;
  /** Full image size; the kernel computes rows `y0` (inclusive) to `y1` (exclusive). */
  readonly width: number;
  readonly height: number;
  readonly y0: number;
  readonly y1: number;
  /** For a kernel that reads an image: that image's 8-bit RGBA for rows `y0..y1` only (`BandJob.input`, cut per band). */
  readonly input?: Uint8ClampedArray;
}

/** 8-bit RGBA for the band's rows, `(y1 - y0) * width * 4` bytes. */
export interface BandResult {
  readonly data: Uint8ClampedArray;
}

export type BandKernel<P = unknown> = (task: BandTask<P>) => BandResult;
