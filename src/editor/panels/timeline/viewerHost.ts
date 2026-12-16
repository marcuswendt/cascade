/**
 * What the Viewer offers the Timeline's frame cache. This half is in the
 * Studio's first paint, so it only registers; the picture and overlay work is
 * in frameSurface.ts, which loads with the Timeline. The newest Viewer to
 * register wins, which in Editor mode is the only one.
 */
export interface ViewerHost {
  /** What is on display, `node:output`, or null when it cannot be pictured. */
  source(): string | null;
  /** Brings the view up to date with the last cook; false if it cannot be pictured. */
  refresh(): Promise<boolean>;
  /** The positioned element an overlay goes in. */
  root(): HTMLElement | undefined;
  /** Where the output is drawn. */
  container(): ParentNode | undefined;
}

let current: ViewerHost | null = null;

export function registerViewerHost(host: ViewerHost): () => void {
  current = host;
  return () => { if (current === host) current = null; };
}

export function viewerHost(): ViewerHost | null {
  return current;
}
