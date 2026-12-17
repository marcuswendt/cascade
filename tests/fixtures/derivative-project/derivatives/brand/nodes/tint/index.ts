// Only the derivative has tint. Its unpinned lib/stages import follows the derivative pin (stages@1).
import { VALUE } from "../../../../lib/stages/value";
export const definition = {
  apiVersion: 1,
  runsOn: "portable",
  version: 1,
  outputs: { result: { kind: "data", type: "float" } }
} as const;

export function execute(node: any) {
  node.outputs.result.set(VALUE);
}
