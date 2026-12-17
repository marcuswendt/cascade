// Project gain, version 2 (current).
export const definition = {
  apiVersion: 1,
  runsOn: "portable",
  version: 2,
  outputs: { result: { kind: "data", type: "float" } }
} as const;

export function execute(node: any) {
  node.outputs.result.set(2);
}
