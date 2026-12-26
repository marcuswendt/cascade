import assert from "node:assert/strict";
import test from "node:test";

import { createRuntime } from "../dist/index.js";
import { createNodeRuntimeHost } from "../dist/node.js";
import { coreNodeRegistration } from "../dist/builtins/core/index.js";

/**
 * `cascade.core.Feedback` — the evaluation construct a simulation needs.
 *
 * Built 2026-09-09, after Marcus tried to dive into the particle node and see
 * its forces: *"how do i jump into the sim node and see its network of
 * forces."* He could not, and the reason was structural — a subnet in Cascade
 * is a grouping whose children cook once each in one flat graph, so "the forces
 * are nodes inside, replayed per timestep" had nowhere to live.
 *
 * A simulation is `state = f(state)` repeated, which is a cycle, and a pure DAG
 * cannot express it. So these tests are about the loop being real: that the
 * contents run N times rather than once, that state actually threads from one
 * step to the next, and that the children are not also cooked by the ordinary
 * order behind the loop's back.
 */

const registrations = new Map();
function core(id) {
  const found = coreNodeRegistration(id);
  assert.ok(found, `${id} is not registered`);
  return found;
}

function project(moduleId, definition, execute) {
  const registration = { kind: "definition-v1", moduleId, definition, loadExecute: async () => execute };
  registrations.set(moduleId, registration);
  return registration;
}

/** Adds `by` to the incoming number. The body of a trivial simulation. */
project(
  "project.Add",
  {
    apiVersion: 1,
    runsOn: "portable",
    inputs: {
      value: { kind: "data", type: "float", default: 0 },
      by: { kind: "data", type: "float", default: 1 },
    },
    outputs: { value: { kind: "data", type: "float" } },
  },
  ({ inputs, outputs }) => outputs.value.set((inputs.value ?? 0) + (inputs.by ?? 0)),
);

/** Counts how many times it ran, so "did the loop actually loop" is answerable
 *  by something other than the result. */
const runCounts = new Map();
project(
  "project.Count",
  {
    apiVersion: 1,
    runsOn: "portable",
    inputs: { value: { kind: "data", type: "float", default: 0 } },
    outputs: { value: { kind: "data", type: "float" } },
  },
  ({ nodeId, inputs, outputs }) => {
    runCounts.set(nodeId, (runCounts.get(nodeId) ?? 0) + 1);
    outputs.value.set(inputs.value ?? 0);
  },
);

let abortController;
let abortAfter = Infinity;
let abortCalls = 0;
project(
  "project.AbortAdd",
  {
    apiVersion: 1,
    runsOn: "portable",
    inputs: { value: { kind: "data", type: "float", default: 0 } },
    outputs: { value: { kind: "data", type: "float" } },
  },
  ({ inputs, outputs }) => {
    abortCalls += 1;
    outputs.value.set((inputs.value ?? 0) + 1);
    if (abortCalls === abortAfter) abortController?.abort("test cancellation");
  },
);

/** Holds the thread for about a millisecond, like a small synchronous solver step. */
let busyCalls = 0;
project(
  "project.BusyAdd",
  {
    apiVersion: 1,
    runsOn: "portable",
    inputs: { value: { kind: "data", type: "float", default: 0 } },
    outputs: { value: { kind: "data", type: "float" } },
  },
  ({ inputs, outputs }) => {
    busyCalls += 1;
    const until = performance.now() + 1;
    while (performance.now() < until);
    outputs.value.set((inputs.value ?? 0) + 1);
  },
);

let throwAfter = Infinity;
let throwCalls = 0;
project(
  "project.ThrowAdd",
  {
    apiVersion: 1,
    runsOn: "portable",
    inputs: { value: { kind: "data", type: "float", default: 0 } },
    outputs: { value: { kind: "data", type: "float" } },
  },
  ({ inputs, outputs }) => {
    throwCalls += 1;
    outputs.value.set((inputs.value ?? 0) + 1);
    if (throwCalls === throwAfter) throw new Error("test feedback failure");
  },
);

/** A constant, for wiring a value in from outside the container. */
project(
  "project.Const",
  {
    apiVersion: 1,
    runsOn: "portable",
    inputs: { value: { kind: "data", type: "float", default: 0 } },
    outputs: { value: { kind: "data", type: "float" } },
  },
  ({ inputs, outputs }) => outputs.value.set(inputs.value ?? 0),
);

function host() {
  return createNodeRuntimeHost({
    modules: {
      resolve: async (id) => registrations.get(id) ?? core(id),
    },
  });
}

function document(nodes, connections = []) {
  return { version: "0.2", nodes, connections };
}

/**
 * The canonical shape: a Feedback whose contents read `Previous`, add one, and
 * write the result to `Output`.
 */
function counterGraph({ steps = 5, initial = 0, body = "project.Add" } = {}) {
  return document(
    [
      { id: "loop", module: "cascade.core.Feedback", inputs: { initial, steps } },
      { id: "prev", module: "cascade.core.Previous", parent: "loop" },
      { id: "body", module: body, parent: "loop", inputs: { by: 1 } },
      { id: "out", module: "cascade.core.Output", parent: "loop", props: { outputIndex: 0 } },
    ],
    [
      [["prev", 0, "value"], ["body", 0, "value"]],
      [["body", 0, "value"], ["out", 0, "input"]],
    ],
  );
}

async function runCounter(options) {
  runCounts.clear();
  const runtime = createRuntime({ host: host() });
  const graph = await runtime.load(counterGraph(options));
  await graph.run();
  return graph;
}

test("the contents run once per step and the state carries forward", async () => {
  const graph = await runCounter({ steps: 5, initial: 0 });
  // Five steps of +1 from zero. A container that ran its contents once would
  // give 1, and one that ran five times without carrying would also give 1 —
  // so this single number discriminates both failures at once.
  assert.equal(graph.getOutput("loop", "result"), 5);
});

test("the initial value seeds the first step", async () => {
  const graph = await runCounter({ steps: 3, initial: 10 });
  assert.equal(graph.getOutput("loop", "result"), 13);
});

test("zero steps returns the initial state rather than failing", async () => {
  // Frame zero of a simulation is where it starts. A graph that throws at the
  // beginning of the timeline is unusable.
  const graph = await runCounter({ steps: 0, initial: 7 });
  assert.equal(graph.getOutput("loop", "result"), 7);
});

test("a fractional step count is refused at the port, not quietly rounded", async () => {
  // `steps` is an `int`, so the runtime's own port validation catches this
  // before the loop sees it — which is the better place for it. A simulation
  // silently running 3 steps when the graph said 3.7 is the kind of nearly-
  // right that is hard to notice.
  await assert.rejects(
    () => runCounter({ steps: 3.7, initial: 0 }),
    (error) => /steps is not a valid int/.test(error.message),
  );
});

test("a negative step count clamps to zero and returns the initial state", async () => {
  // -4 is a valid int, so the port lets it through and the loop clamps. Zero
  // steps is already the defined answer for "nothing has happened yet", so a
  // negative frame is the same statement made carelessly rather than an error
  // worth stopping a render for.
  assert.equal((await runCounter({ steps: -4, initial: 2 })).getOutput("loop", "result"), 2);
});

test("the children are run by the loop and not also by the ordinary order", async () => {
  // The failure this catches is subtle and would read as a simulation that is
  // one step wrong: if the children stayed in the main cook order they would
  // each run a sixth time, outside the loop, with whatever state the last step
  // left behind.
  runCounts.clear();
  const runtime = createRuntime({ host: host() });
  const graph = await runtime.load(
    document(
      [
        { id: "loop", module: "cascade.core.Feedback", inputs: { initial: 0, steps: 4 } },
        { id: "prev", module: "cascade.core.Previous", parent: "loop" },
        { id: "count", module: "project.Count", parent: "loop" },
        { id: "out", module: "cascade.core.Output", parent: "loop", props: { outputIndex: 0 } },
      ],
      [
        [["prev", 0, "value"], ["count", 0, "value"]],
        [["count", 0, "value"], ["out", 0, "input"]],
      ],
    ),
  );
  await graph.run();
  assert.equal(runCounts.get("count"), 4);
});

test("a value wired in from outside reaches every step", async () => {
  runCounts.clear();
  const runtime = createRuntime({ host: host() });
  const graph = await runtime.load(
    document(
      [
        { id: "size", module: "project.Const", inputs: { value: 3 } },
        { id: "loop", module: "cascade.core.Feedback", inputs: { initial: 0, steps: 4 } },
        { id: "prev", module: "cascade.core.Previous", parent: "loop" },
        { id: "body", module: "project.Add", parent: "loop" },
        { id: "out", module: "cascade.core.Output", parent: "loop", props: { outputIndex: 0 } },
      ],
      [
        [["prev", 0, "value"], ["body", 0, "value"]],
        // The outside value drives the step size, so a container scheduled
        // before its source would add `undefined` and produce NaN.
        [["size", 0, "value"], ["body", 1, "by"]],
        [["body", 0, "value"], ["out", 0, "input"]],
      ],
    ),
  );
  await graph.run();
  assert.equal(graph.getOutput("loop", "result"), 12);
});

test("a value wired from a feedback child delays an outside consumer until the loop finishes", async () => {
  const runtime = createRuntime({ host: host() });
  const graph = await runtime.load(
    document(
      [
        // Authored first on purpose: only the lifted dependency can put this
        // after the container, because its wire originates at a loop child.
        { id: "consumer", module: "project.Add", inputs: { by: 10 } },
        { id: "loop", module: "cascade.core.Feedback", inputs: { initial: 0, steps: 2 } },
        { id: "prev", module: "cascade.core.Previous", parent: "loop" },
        { id: "body", module: "project.Add", parent: "loop", inputs: { by: 1 } },
        { id: "out", module: "cascade.core.Output", parent: "loop", props: { outputIndex: 0 } },
      ],
      [
        [["prev", 0, "value"], ["body", 0, "value"]],
        [["body", 0, "value"], ["out", 0, "input"]],
        [["body", 0, "value"], ["consumer", 0, "value"]],
      ],
    ),
  );
  await graph.run();
  assert.equal(graph.getOutput("loop", "result"), 2);
  assert.equal(graph.getOutput("consumer", "value"), 12);
});

test("Previous reports the step index", async () => {
  // What a force needs to evolve noise or ramp a strength across a run, and the
  // reason it is an output rather than a global: a step-dependent node stays a
  // pure function of its inputs.
  const runtime = createRuntime({ host: host() });
  const graph = await runtime.load(
    document(
      [
        { id: "loop", module: "cascade.core.Feedback", inputs: { initial: 0, steps: 4 } },
        { id: "prev", module: "cascade.core.Previous", parent: "loop" },
        // value + step: 0+0, then 0+1, 1+2, 3+3 → 6.
        { id: "body", module: "project.Add", parent: "loop" },
        { id: "out", module: "cascade.core.Output", parent: "loop", props: { outputIndex: 0 } },
      ],
      [
        [["prev", 0, "value"], ["body", 0, "value"]],
        [["prev", 1, "step"], ["body", 1, "by"]],
        [["body", 0, "value"], ["out", 0, "input"]],
      ],
    ),
  );
  await graph.run();
  assert.equal(graph.getOutput("loop", "result"), 6);
});

test("a container with no Output says so rather than silently not simulating", async () => {
  const runtime = createRuntime({ host: host() });
  const graph = await runtime.load(
    document(
      [
        { id: "loop", module: "cascade.core.Feedback", inputs: { initial: 1, steps: 3 } },
        { id: "prev", module: "cascade.core.Previous", parent: "loop" },
        { id: "body", module: "project.Add", parent: "loop", inputs: { by: 1 } },
      ],
      [[["prev", 0, "value"], ["body", 0, "value"]]],
    ),
  );
  const result = await graph.run();
  assert.equal(result.status, "failed");
  assert.ok(
    result.diagnostics.some((diagnostic) =>
      /no cascade.core.Output inside it/.test(diagnostic.message),
    ),
    "the diagnostic should name what to add",
  );
});

test("an empty container with zero steps is still fine", async () => {
  // The no-Output check only fires when a step would actually run. Refusing an
  // empty container at frame zero would make a half-built graph unopenable.
  const runtime = createRuntime({ host: host() });
  const graph = await runtime.load(
    document([{ id: "loop", module: "cascade.core.Feedback", inputs: { initial: 5, steps: 0 } }]),
  );
  const result = await graph.run();
  assert.equal(result.status, "completed");
  assert.equal(graph.getOutput("loop", "result"), 5);
});

test("Previous outside a container emits its own initial rather than throwing", async () => {
  // A node dragged out of a loop should show something explicable. The
  // alternative is a graph that cannot be edited without first being valid.
  const runtime = createRuntime({ host: host() });
  const graph = await runtime.load(
    document([{ id: "prev", module: "cascade.core.Previous", inputs: { initial: 42 } }]),
  );
  await graph.run();
  assert.equal(graph.getOutput("prev", "value"), 42);
  assert.equal(graph.getOutput("prev", "step"), 0);
});

test("nested feedback: an inner loop runs to completion inside each outer step", async () => {
  // The reason the carried state is keyed by container id. Two steps outside,
  // three inside, each adding one: 2 x 3 = 6.
  const runtime = createRuntime({ host: host() });
  const graph = await runtime.load(
    document(
      [
        { id: "outer", module: "cascade.core.Feedback", inputs: { initial: 0, steps: 2 } },
        { id: "outerPrev", module: "cascade.core.Previous", parent: "outer" },
        { id: "inner", module: "cascade.core.Feedback", parent: "outer", inputs: { steps: 3 } },
        { id: "innerPrev", module: "cascade.core.Previous", parent: "inner" },
        { id: "innerBody", module: "project.Add", parent: "inner", inputs: { by: 1 } },
        { id: "innerCount", module: "project.Count", parent: "inner" },
        { id: "innerOut", module: "cascade.core.Output", parent: "inner", props: { outputIndex: 0 } },
        { id: "outerOut", module: "cascade.core.Output", parent: "outer", props: { outputIndex: 0 } },
      ],
      [
        [["outerPrev", 0, "value"], ["inner", 0, "initial"]],
        [["innerPrev", 0, "value"], ["innerBody", 0, "value"]],
        [["innerBody", 0, "value"], ["innerCount", 0, "value"]],
        [["innerCount", 0, "value"], ["innerOut", 0, "input"]],
        [["inner", 0, "result"], ["outerOut", 0, "input"]],
      ],
    ),
  );
  await graph.run();
  assert.equal(graph.getOutput("outer", "result"), 6);
  assert.equal(runCounts.get("innerCount"), 6);
});

test("an external source for a nested feedback child delays every enclosing loop", async () => {
  const runtime = createRuntime({ host: host() });
  const graph = await runtime.load(
    document(
      [
        { id: "outer", module: "cascade.core.Feedback", inputs: { initial: 0, steps: 2 } },
        { id: "outerPrev", module: "cascade.core.Previous", parent: "outer" },
        { id: "inner", module: "cascade.core.Feedback", parent: "outer", inputs: { initial: 0, steps: 2 } },
        { id: "innerPrev", module: "cascade.core.Previous", parent: "inner" },
        { id: "innerBody", module: "project.Add", parent: "inner" },
        { id: "innerOut", module: "cascade.core.Output", parent: "inner", props: { outputIndex: 0 } },
        { id: "outerOut", module: "cascade.core.Output", parent: "outer", props: { outputIndex: 0 } },
        // The extra source hop makes the outer container ready before the
        // nested input unless that dependency is lifted through both loops.
        { id: "source", module: "project.Const" },
        { id: "seed", module: "project.Const" },
        { id: "seedStart", module: "project.Const", inputs: { value: 3 } },
      ],
      [
        // The nested result is deliberately not the outer result. The source
        // must still run before the outer container because the outer executes
        // every child, including this otherwise independent nested loop.
        [["outerPrev", 0, "value"], ["outerOut", 0, "input"]],
        [["innerPrev", 0, "value"], ["innerBody", 0, "value"]],
        [["seedStart", 0, "value"], ["seed", 0, "value"]],
        [["seed", 0, "value"], ["source", 0, "value"]],
        [["source", 0, "value"], ["innerBody", 1, "by"]],
        [["innerBody", 0, "value"], ["innerOut", 0, "input"]],
      ],
    ),
  );
  await graph.run();
  assert.equal(graph.getOutput("inner", "result"), 6);
});

test("cancelling feedback does not publish partial result or history", async () => {
  const runtime = createRuntime({ host: host() });
  const graph = await runtime.load(counterGraph({ steps: 4, body: "project.AbortAdd" }));
  await graph.setProp("loop", "history", 4);

  abortAfter = Infinity;
  abortCalls = 0;
  await graph.run();
  assert.equal(graph.getOutput("loop", "result"), 4);
  assert.deepEqual(graph.getOutput("loop", "history"), [1, 2, 3, 4]);

  abortController = new AbortController();
  abortAfter = 2;
  abortCalls = 0;
  const result = await graph.run({ signal: abortController.signal });
  assert.equal(result.status, "cancelled");
  assert.equal(graph.getOutput("loop", "result"), 4);
  assert.deepEqual(graph.getOutput("loop", "history"), [1, 2, 3, 4]);
  abortController = undefined;
});

test("a timer's cancel lands during a long loop of synchronous nodes", async () => {
  // A thousand steps at about a millisecond each. A timer cancels at 30 ms; if
  // the loop never yielded, the timer would wait for the whole run.
  busyCalls = 0;
  const graph = await createRuntime({ host: host() }).load(counterGraph({ steps: 1000, body: "project.BusyAdd" }));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort("test cancellation"), 30);
  try {
    const result = await graph.run({ signal: controller.signal });
    assert.equal(result.status, "cancelled");
    assert.ok(busyCalls < 1000, `expected the cancel to stop the loop early, ran ${busyCalls} steps`);
  } finally {
    clearTimeout(timer);
  }
});

test("feedback clears transient carried state when a child throws", async () => {
  const runtime = createRuntime({ host: host() });
  const graph = await runtime.load(counterGraph({ steps: 4, body: "project.ThrowAdd" }));
  throwAfter = 2;
  throwCalls = 0;
  const failed = await graph.run();
  assert.equal(failed.status, "failed");
  assert.equal(failed.diagnostics[0].path, "body");
  // White-box by design: the leak is transient runtime state and has no public
  // value surface. A failed loop must not remain registered as live.
  assert.equal(graph.feedbackState.size, 0);

  throwAfter = Infinity;
  throwCalls = 0;
  const recovered = await graph.run();
  assert.equal(recovered.status, "completed");
  assert.equal(graph.getOutput("loop", "result"), 4);
});

test("feedback history and result use ordinary staged output events", async () => {
  const graph = await runCounter({ steps: 2, initial: 0 });
  await graph.setProp("loop", "history", 2);
  const outputs = [];
  graph.subscribe((event) => {
    if (event.type === "node:output" && event.nodeId === "loop")
      outputs.push(event.outputName);
  });
  await graph.run();
  assert.deepEqual(outputs.sort(), ["history", "result"]);
});

test("history is empty unless asked for", async () => {
  // The default has to be empty. A loop that quietly held every step of its own
  // geometry is the difference between a preview and a tab that runs out of
  // memory, and nothing in the graph would say so.
  const graph = await runCounter({ steps: 5, initial: 0 });
  assert.deepEqual(graph.getOutput("loop", "history"), []);
});

test("history keeps the last N steps, oldest first", async () => {
  runCounts.clear();
  const runtime = createRuntime({ host: host() });
  const graph = await runtime.load(
    document(
      [
        {
          id: "loop",
          module: "cascade.core.Feedback",
          inputs: { initial: 0, steps: 6 },
          props: { history: 3 },
        },
        { id: "prev", module: "cascade.core.Previous", parent: "loop" },
        { id: "body", module: "project.Add", parent: "loop", inputs: { by: 1 } },
        { id: "out", module: "cascade.core.Output", parent: "loop", props: { outputIndex: 0 } },
      ],
      [
        [["prev", 0, "value"], ["body", 0, "value"]],
        [["body", 0, "value"], ["out", 0, "input"]],
      ],
    ),
  );
  await graph.run();
  // Six steps of +1; the last three results are 4, 5, 6, oldest first.
  assert.deepEqual(graph.getOutput("loop", "history"), [4, 5, 6]);
  assert.equal(graph.getOutput("loop", "result"), 6);
});

test("a history shorter than the cap holds every step", async () => {
  runCounts.clear();
  const runtime = createRuntime({ host: host() });
  const graph = await runtime.load(
    document(
      [
        {
          id: "loop",
          module: "cascade.core.Feedback",
          inputs: { initial: 0, steps: 2 },
          props: { history: 10 },
        },
        { id: "prev", module: "cascade.core.Previous", parent: "loop" },
        { id: "body", module: "project.Add", parent: "loop", inputs: { by: 1 } },
        { id: "out", module: "cascade.core.Output", parent: "loop", props: { outputIndex: 0 } },
      ],
      [
        [["prev", 0, "value"], ["body", 0, "value"]],
        [["body", 0, "value"], ["out", 0, "input"]],
      ],
    ),
  );
  await graph.run();
  assert.deepEqual(graph.getOutput("loop", "history"), [1, 2]);
});

test("targeting a node inside a Feedback runs the Feedback it belongs to", async () => {
  // Trap 6: the target's closure left out the enclosing container, and the
  // main order then filtered the target out, so nothing cooked at all.
  const runtime = createRuntime({ host: host() });
  const graph = await runtime.load(counterGraph({ steps: 5, initial: 0 }));
  const run = await graph.run({ target: { kind: "node", nodeId: "body" } });
  assert.deepEqual(run.diagnostics, []);
  assert.equal(graph.getOutput("loop", "result"), 5);
});

test("a dangling child of a Feedback is not loaded when the target is the loop", async () => {
  // Trap 5: the loop ran every child, but only the target's closure had its
  // executor loaded. A child that feeds nothing would fail with executor-missing.
  let strayLoads = 0;
  registrations.set("project.Stray", {
    kind: "definition-v1",
    moduleId: "project.Stray",
    definition: {
      apiVersion: 1,
      runsOn: "portable",
      outputs: { value: { kind: "data", type: "float" } },
    },
    loadExecute: async () => {
      strayLoads += 1;
      return ({ outputs }) => outputs.value.set(99);
    },
  });
  const document5 = counterGraph({ steps: 5, initial: 0 });
  document5.nodes.push({ id: "stray", module: "project.Stray", parent: "loop" });
  const runtime = createRuntime({ host: host() });
  const graph = await runtime.load(document5);
  const run = await graph.run({ target: { kind: "node", nodeId: "loop" } });
  assert.deepEqual(run.diagnostics, []);
  assert.equal(run.status, "completed");
  assert.equal(graph.getOutput("loop", "result"), 5);
  assert.equal(strayLoads, 0);
});

test("a Cache node inside a Feedback reports its cache as off rather than failing", async () => {
  // Trap 7: planCaches sees only the main order, so a cache inside a loop has
  // no plan entry, and finishing it read `info.key` from undefined.
  const runtime = createRuntime({ host: host() });
  const graph = await runtime.load(
    document(
      [
        { id: "loop", module: "cascade.core.Feedback", inputs: { initial: 0, steps: 3 } },
        { id: "prev", module: "cascade.core.Previous", parent: "loop" },
        { id: "body", module: "project.Add", parent: "loop", inputs: { by: 1 } },
        { id: "cache", module: "cascade.core.Cache", parent: "loop" },
        { id: "out", module: "cascade.core.Output", parent: "loop", props: { outputIndex: 0 } },
      ],
      [
        [["prev", 0, "value"], ["body", 0, "value"]],
        [["body", 0, "value"], ["cache", 0, "value"]],
        [["cache", 0, "value"], ["out", 0, "input"]],
      ],
    ),
  );
  const run = await graph.run();
  assert.deepEqual(run.diagnostics, []);
  assert.equal(graph.getOutput("loop", "result"), 3);
  assert.equal(graph.getOutput("cache", "cache").state, "off");
});
