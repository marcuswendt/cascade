/**
 * Whether a loop can cook on a worker thread. Asked once, before the run: a
 * loop never moves after it has started.
 */
import { whyNotPure } from "./pureNode.js";
import { loopKind } from "./runtimeTopology.js";
import type { RuntimeNode } from "./runtimeTypes.js";

/** The first node that keeps a loop on the page, and why: "`nodeId` `reason`" reads as a sentence. */
export interface LoopStays {
  readonly nodeId: string;
  readonly reason: string;
}

/**
 * "yes", or what keeps the loop `owner` on the page. `body` is every node
 * inside, nested loops' too.
 *
 * The rules are those for reusing a piece, with one more. A Feedback loop is a
 * pure function of its inputs, so a piece that holds one can be reused, but it
 * stays on the page. Other differences are not here but in `loopSignature`:
 * reuse also needs a result inside the body, and leaves a nested loop to the
 * loop around it. What a node is given is not looked at: a value that cannot
 * cross is refused when it is packed.
 */
export function loopMove(owner: RuntimeNode, body: readonly RuntimeNode[]): "yes" | LoopStays {
  if (loopKind(owner) === "feedback") return { nodeId: owner.id, reason: FEEDBACK };
  for (const node of body) {
    const reason = loopKind(node) === "feedback" ? FEEDBACK : whyNotPure(node);
    if (reason) return { nodeId: node.id, reason };
  }
  return "yes";
}

const FEEDBACK = "is a Feedback loop";
