/**
 * Notices, from the page, a node in the loop worker that runs past its time
 * limit. The worker holds a node to its limit itself, but not one that never
 * gives its thread back.
 *
 * The worker posts each node as it starts, before the node can block, on a port
 * of the run's own. The page leaves that port unread until a limit could have
 * passed, so a loop that finishes in time costs it nothing.
 */
import { LoopFault, pastLimit } from './loopRun.js';

/** A node that started and when, by `clock`; no id when the loop is between nodes. */
export type NodeStart = readonly [id: string | undefined, at: number];

/** The same on every thread. */
export const clock = (): number => performance.timeOrigin + performance.now();

/** What the worker gets on top of a limit, to report the node itself. */
const GRACE = 100;

/** Calls `stuck` once, with the fault. The function that comes back ends the watch. */
export function watchLimits(limits: ReadonlyMap<string, number>, port: MessagePort, stuck: (fault: LoopFault) => void): () => void {
  let latest: NodeStart = [undefined, 0];
  let more = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const lookIn = (ms: number): void => { timer = setTimeout(look, ms); };
  const look = (): void => {
    if (!port.onmessage) {
      port.onmessage = ({ data }: MessageEvent<NodeStart>) => { latest = data; more = true; };
      return lookIn(GRACE);
    }
    // They arrive one by one, so the last to start is known once no more come.
    if (more) {
      more = false;
      return lookIn(GRACE);
    }
    const [id, at] = latest;
    const limit = id === undefined ? undefined : limits.get(id);
    if (id === undefined || limit === undefined) return lookIn(1000);
    const left = at + limit + GRACE - clock();
    if (left > 0) lookIn(Math.min(left, 1000));
    else stuck(pastLimit(id, limit));
  };
  if (limits.size) lookIn(Math.min(...limits.values()) + GRACE);
  return () => { clearTimeout(timer); port.close(); };
}
