import assert from "node:assert/strict";
import { test } from "node:test";

import { builtinNodeRegistrations } from "../dist/builtins/index.js";
import { cook } from "./geometryNodes.mjs";

const node = (name) => builtinNodeRegistrations.find(({ moduleId }) => moduleId === `cascade.geo.${name}`);
const box = async () => (await cook(node("Box"), {})).geometry;
const material = async (geometry, inputs = {}, props = {}) => (await cook(node("Material"), { geometry, ...inputs }, props)).geometry;
const values = (geometry, name) => Array.from(geometry.primitive[name].data, (value) => Math.round(value * 1000) / 1000);

test("writes what the card reads, and Cd only when asked", async () => {
  const plain = await box();
  const made = await material(plain, { roughness: 0.25, metallic: 1, emission: [0.5, 2, 0, 1], baseColor: [1, 0, 0, 1] });
  assert.deepEqual(Object.keys(made.primitive).sort(), ["Ce", "metallic", "rough"]);
  assert.deepEqual(values(made, "rough"), Array(6).fill(0.25));
  assert.deepEqual(values(made, "metallic"), Array(6).fill(1));
  assert.deepEqual(values(made, "Ce"), Array(6).fill([0.5, 2, 0]).flat());
  assert.deepEqual(Object.keys(plain.primitive), [], "the input is left alone");
  assert.deepEqual(values(await material(plain, { baseColor: [1, 0, 0, 1] }, { setColor: true }), "Cd"), Array(6).fill([1, 0, 0, 1]).flat());
});

test("its defaults are matte, no metal, no glow", async () => {
  const made = await material(await box());
  assert.deepEqual(["rough", "metallic", "Ce"].map((name) => [...new Set(values(made, name))]), [[1], [0], [0]]);
  assert.equal(made.primitive.Cd, undefined);
});

test("changes only its group, and leaves the rest looking as it did", async () => {
  const some = await material(await box(), { roughness: 0.25, baseColor: [1, 0, 0, 1] }, { group: "0 1", setColor: true });
  assert.deepEqual(values(some, "rough"), [0.25, 0.25, 1, 1, 1, 1]);
  assert.deepEqual(values(some, "Cd").slice(4, 12), [1, 0, 0, 1, 0.72, 0.72, 0.74, 1]);
  const more = await material(some, { roughness: 0.5, metallic: 1 }, { group: "5" });
  assert.deepEqual(values(more, "rough"), [0.25, 0.25, 1, 1, 1, 0.5]);
  assert.deepEqual(values(more, "metallic"), [0, 0, 0, 0, 0, 1]);
});

test("matches the group once, so a pattern may read what it changes", async () => {
  const some = await material(await box(), { roughness: 0.25 }, { group: "0 1" });
  const turned = await material(some, { roughness: 1, metallic: 1 }, { group: "@rough<0.5" });
  assert.deepEqual(values(turned, "metallic"), [1, 1, 0, 0, 0, 0]);
});

test("refuses a value that is not a number, and part of an attribute of another size", async () => {
  await assert.rejects(material(undefined, { roughness: NaN }), /rough needs finite numbers/);
  const odd = await box();
  const text = { ...odd, primitive: { rough: { storage: "f64", size: 2, data: new Float64Array(12) } } };
  await assert.rejects(material(text, {}, { group: "0" }), /clear the group/);
  assert.equal((await material(text)).primitive.rough.size, 1);
});
