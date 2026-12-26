import { once } from "node:events";
import { Worker } from "node:worker_threads";

const SOURCE = `
  import { parentPort } from "node:worker_threads";
  import { Crossing } from ${JSON.stringify(new URL("../dist/crossing.js", import.meta.url).href)};
  import { packError, unpackError } from ${JSON.stringify(new URL("../dist/crossingError.js", import.meta.url).href)};
  let crossing;
  let kept = [];
  const frozen = (value) => typeof value !== "object" || value === null || ArrayBuffer.isView(value) ||
    (Object.isFrozen(value) && Object.values(value).every(frozen));
  parentPort.on("message", ({ message, ask, limit, error }) => {
    if (limit) crossing = new Crossing(limit);
    if (error) return parentPort.postMessage(packError(unpackError(error)));
    const values = crossing.unpack(message);
    kept.push(...values);
    // "again": as a node would make them, new objects that share nothing with what came.
    const back = ask === "kept" ? kept : ask === "again" ? structuredClone(values) : values;
    const facts = { frozen: values.map(frozen), same: values.map((value) => kept.indexOf(value)) };
    parentPort.postMessage({ facts, message: crossing.pack(back.map((value) => ({ nodeId: "back", port: "out", value }))) });
  });
`;

/** A worker thread with its own `Crossing`. `send` packs, posts, and unpacks what comes back. */
export function worker(crossing, limit = 2 ** 28) {
  const thread = new Worker(new URL(`data:text/javascript,${encodeURIComponent(SOURCE)}`));
  const post = async (data) => {
    thread.postMessage({ limit, ...data });
    limit = undefined;
    return (await once(thread, "message"))[0];
  };
  return {
    async send(values, { ask, once: single } = {}) {
      const message = crossing.pack(values.map((value, index) => ({ nodeId: "n", port: `p${index}`, value, once: single })));
      const answer = await post({ message, ask });
      return { message, answer: answer.message, facts: answer.facts, values: crossing.unpack(answer.message) };
    },
    error: (error) => post({ error }),
    stop: () => thread.terminate(),
  };
}
