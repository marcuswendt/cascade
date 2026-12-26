import assert from "node:assert/strict";
import test from "node:test";

import { createRuntime } from "../dist/index.js";
import { createNodeRuntimeHost } from "../dist/node.js";

/** `run({ onLoopPass })`: what a host sees of a loop as it goes by. An outer Feedback of 2 steps holds an inner one of 3. */

const add = {
  kind: "definition-v1",
  moduleId: "project.AddOne",
  definition: {
    apiVersion: 1,
    runsOn: "portable",
    inputs: { value: { kind: "data", type: "any", default: 0 } },
    outputs: { value: { kind: "data", type: "any" } },
  },
  loadExecute: async () => ({ inputs, outputs }) => outputs.value.set(Number(inputs.value) + 1),
};

const nested = {
  version: "0.2",
  nodes: [
    { id: "outer", module: "cascade.core.Feedback", inputs: { initial: 0, steps: 2 } },
    { id: "outerPrevious", module: "cascade.core.Previous", parent: "outer" },
    { id: "inner", module: "cascade.core.Feedback", parent: "outer", inputs: { steps: 3 } },
    { id: "innerPrevious", module: "cascade.core.Previous", parent: "inner" },
    { id: "add", module: "project.AddOne", parent: "inner" },
    { id: "innerOut", module: "cascade.core.Output", parent: "inner" },
    { id: "outerOut", module: "cascade.core.Output", parent: "outer" },
  ],
  connections: [
    [["outerPrevious", 0, "value"], ["inner", 0, "initial"]],
    [["innerPrevious", 0, "value"], ["add", 0, "value"]],
    [["add", 0, "value"], ["innerOut", 0, "input"]],
    [["inner", 0, "result"], ["outerOut", 0, "input"]],
  ],
};

async function run(onLoopPass) {
  const reports = [];
  const host = createNodeRuntimeHost({ modules: { resolve: async (id) => (id === add.moduleId ? add : null) } });
  const runtime = createRuntime({ host: { ...host, report: (diagnostic) => reports.push(diagnostic) } });
  const graph = await runtime.load(structuredClone(nested));
  const result = await graph.run(onLoopPass ? { onLoopPass: (pass) => onLoopPass(pass, graph) } : {});
  const value = graph.getOutput("outer", "result");
  return { runtime, graph, result, value, reports };
}

test("onLoopPass sees every pass of every loop, with that pass's outputs, inner loops first", async () => {
  const seen = [];
  const { runtime, result, value } = await run(({ loopId, kind, index, count }, graph) =>
    seen.push(`${loopId} ${kind} ${index}/${count} add=${graph.getOutputs("add").get("value")}`));
  assert.equal(result.status, "completed");
  assert.equal(value, 6);
  assert.deepEqual(seen, [
    "inner step 0/3 add=1", "inner step 1/3 add=2", "inner step 2/3 add=3", "outer step 0/2 add=3",
    "inner step 0/3 add=4", "inner step 1/3 add=5", "inner step 2/3 add=6", "outer step 1/2 add=6",
  ]);
  await runtime.dispose();
});

test("an onLoopPass that throws is reported, and the result is the same", async () => {
  const { runtime, result, value, reports } = await run(() => { throw new Error("the viewer broke"); });
  assert.equal(result.status, "completed");
  assert.equal(value, 6);
  assert.equal(reports.length, 8);
  assert.match(reports[0].message, /the viewer broke/);
  await runtime.dispose();
});

test("onLoopPass belongs to its own run", async () => {
  let calls = 0;
  const { runtime, graph } = await run(() => { calls += 1; });
  assert.equal(calls, 8);
  await graph.run();
  assert.equal(calls, 8);
  await runtime.dispose();
});
