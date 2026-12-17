// The derivative gain, version 1: wins over the project for project.gain@1.
export const definition = {
  apiVersion: 1,
  runsOn: "portable",
  version: 1,
  outputs: { result: { kind: "data", type: "float" } }
} as const;

export function execute(node: any) {
  node.out("result").setValue(1);
}
