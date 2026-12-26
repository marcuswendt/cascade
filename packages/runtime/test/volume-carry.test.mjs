import assert from "node:assert/strict";
import test from "node:test";

import { fillAttribute } from "../dist/geometry/attributeFill.js";
import { removeAttribute, removeDetail, setDetail } from "../dist/geometry/attributes.js";
import { deleteElements } from "../dist/geometry/delete.js";
import { elementExpression } from "../dist/geometry/elementExpression.js";
import { createGroup } from "../dist/geometry/groupCreate.js";
import { matchGroupPattern } from "../dist/geometry/groupPattern.js";
import { mergeGeometries } from "../dist/geometry/merge.js";
import { mergePieces, splitPieces } from "../dist/geometry/pieces.js";
import { promoteAttribute } from "../dist/geometry/promote.js";
import { Rebuild } from "../dist/geometry/rebuild.js";
import { geometryOf, grid, names } from "./volumeFixtures.mjs";

const a = grid("a");
const bb = grid("bb", { origin: [10, 0, 0] });
const ccc = grid("ccc", { origin: [20, 0, 0] });
/** A triangle at x = 0, then a, a triangle at x = 5, bb, ccc. */
const mixed = () => geometryOf([0, a, 5, bb, ccc]);

const same = (geometry, volumes) => {
  assert.equal(geometry.volumes?.length ?? 0, volumes.length);
  volumes.forEach((volume, index) => assert.equal(geometry.volumes[index], volume, `volume ${index}`));
};

test("Merge keeps grids in input order, shared", () => {
  same(mergeGeometries([geometryOf([bb, 0]), geometryOf([1]), geometryOf([a])]), [bb, a]);
});

test("Delete takes a volume's own grid with it", () => {
  const mask = (...gone) => Uint8Array.from({ length: 5 }, (_, index) => (gone.includes(index) ? 1 : 0));
  same(deleteElements(mixed(), "primitive", mask(1)), [bb, ccc]);
  same(deleteElements(mixed(), "primitive", mask(0, 3)), [a, ccc]);
  same(deleteElements(mixed(), "primitive", mask(1, 3, 4)), []);
  // Deleting every point leaves the volumes, which use none.
  const left = deleteElements(mixed(), "point", new Uint8Array(6).fill(1));
  assert.equal(left.primitiveCount, 3);
  same(left, [a, bb, ccc]);
});

test("a pattern selects in geometry that holds only volumes", () => {
  const only = geometryOf([a, bb]);
  assert.deepEqual([...matchGroupPattern(only, "primitive", "1")], [0, 1]);
  same(deleteElements(only, "primitive", matchGroupPattern(only, "primitive", "0")), [bb]);
  assert.throws(() => elementExpression(only, "primitive", "@nothing"), /nothing/);
  assert.throws(() => fillAttribute(only, { level: "primitive", name: "w", type: "float", operation: "add" }, () => 1), /use Set/);
});

test("Group by box tests a volume's middle; by direction leaves it out", () => {
  const box = (partial) => createGroup(mixed(), {
    name: "near", level: "primitive", bounds: { size: [1, 1, 1], center: [10.5, 0.5, 0.5], partial },
  });
  for (const partial of [false, true]) {
    assert.deepEqual([...box(partial).primitiveGroups.near], [0, 0, 0, 1, 0]);
    same(box(partial), [a, bb, ccc]);
  }
  const up = createGroup(mixed(), { name: "up", level: "primitive", normal: { direction: [0, 0, 1], spreadAngle: 180 } });
  assert.deepEqual([...up.primitiveGroups.up], [1, 0, 1, 0, 0]);
});

test("attribute edits keep every grid, and @P is a volume's middle", () => {
  let geometry = mixed();
  geometry = fillAttribute(geometry, { level: "primitive", name: "x", type: "float" }, elementExpression(geometry, "primitive", "@P.x"));
  assert.deepEqual([1, 3, 4].map((primitive) => geometry.primitive.x.data[primitive]), [0.5, 10.5, 20.5]);
  geometry = promoteAttribute(geometry, { name: "x", from: "primitive", to: "detail", reduction: "max" });
  geometry = removeDetail(setDetail(geometry, "note", 1), "note");
  geometry = fillAttribute(geometry, { level: "point", name: "w", type: "float" }, () => 1);
  same(removeAttribute(geometry, "point", "w"), [a, bb, ccc]);
});

test("pieces take their own grids, and merge back in piece order", () => {
  const pieces = splitPieces(mixed(), { kind: "primitive" });
  assert.deepEqual(pieces.map(names), [[], ["a"], [], ["bb"], ["ccc"]]);
  same(mergePieces([pieces[4], pieces[0], pieces[1]], mixed()), [ccc, a]);
  assert.deepEqual(splitPieces(mixed(), { kind: "connected" }).map(names), [[], ["a"], [], ["bb"], ["ccc"]]);
  const keyed = fillAttribute(mixed(), { level: "primitive", name: "id", type: "integer" }, (primitive) => primitive % 2);
  assert.deepEqual(splitPieces(keyed, { kind: "attribute", attribute: "id" }).map(names), [["ccc"], ["a", "bb"]]);
  same(mergePieces([], mixed()), []);
});

test("Rebuild gives each new primitive its source's grid", () => {
  const rebuild = new Rebuild(mixed(), 3);
  for (const primitive of [4, 1]) rebuild.addPrimitive(primitive, [], []);
  same(rebuild.build(), [ccc, a]);
});
