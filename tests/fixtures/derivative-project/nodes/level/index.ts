// A project node: unpinned lib/stages is the current version.
import { VALUE } from "../../lib/stages/value";

export const definition = {
  apiVersion: 1,
  runsOn: "portable",
  outputs: { result: { kind: "data", type: "float" } }
} as const;

export function execute(node: any) {
  node.outputs.result.set(VALUE);
}
