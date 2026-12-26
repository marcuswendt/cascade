import assert from "node:assert/strict";
import test from "node:test";

import { fillAttribute } from "../dist/geometry/attributeFill.js";
import { removeAttribute, removeDetail, setDetail } from "../dist/geometry/attributes.js";
import { copyToPoints } from "../dist/geometry/copy.js";
import { deleteElements } from "../dist/geometry/delete.js";
import { createGroup } from "../dist/geometry/groupCreate.js";
import { mergeGeometries } from "../dist/geometry/merge.js";
import { mergePieces, splitPieces } from "../dist/geometry/pieces.js";
import { promoteAttribute } from "../dist/geometry/promote.js";
import { Rebuild } from "../dist/geometry/rebuild.js";
import { MIRROR, SKEW, copy, expanded, face, flat, grid, packedGeometry, solid, wedge } from "./packedFixtures.mjs";

const air = grid("air", { origin: [30, 0, 0] });
/** A triangle, a solid, a volume, a wedge, a triangle, and the solid again. */
const mixed = () => packedGeometry([0, copy(solid, [10, 0, 0], SKEW), air, copy(wedge, [20, 0, 0]), 5, copy(solid, [0, 7, 1], MIRROR)]);
const hand = () => expanded(mixed());

/** Only the shapes in use are kept, each once, and each copy still has its own. */
function holds(geometry, shapes) {
  assert.deepEqual(geometry.packed?.shape.length ?? 0, shapes.length);
  if (!shapes.length) return assert.equal(geometry.packed, undefined);
  assert.equal(geometry.packed.shapes.length, new Set(shapes).size);
  shapes.forEach((shape, index) =>
    assert.equal(geometry.packed.shapes[geometry.packed.shape[index]], shape, `copy ${index}`));
}

test("Merge joins copies in order and keeps a shared shape once", () => {
  const first = packedGeometry([copy(solid, [1, 2, 3], SKEW), 0]);
  const second = packedGeometry([copy(wedge, [4, 0, 0]), copy(solid, [8, 0, 0])]);
  const merged = mergeGeometries([first, packedGeometry([9]), second]);
  holds(merged, [solid, wedge, solid]);
  assert.deepEqual(expanded(merged), [...expanded(first), ...expanded(packedGeometry([9])), ...expanded(second)]);
  const beside = mergeGeometries([packedGeometry([air]), first]);
  holds(beside, [solid]);
  assert.deepEqual(expanded(beside), ["air", ...expanded(first)]);
});

test("Delete takes a copy's shape and 3x3 with it, and drops unused shapes", () => {
  const mask = (...gone) => Uint8Array.from({ length: 6 }, (_, index) => (gone.includes(index) ? 1 : 0));
  const without = (...gone) => hand().filter((_, index) => !gone.includes(index));
  for (const [gone, shapes] of [[[1], [wedge, solid]], [[3], [solid, solid]], [[0, 1, 5], [wedge]], [[1, 3, 5], []]]) {
    const left = deleteElements(mixed(), "primitive", mask(...gone));
    holds(left, shapes);
    assert.deepEqual(expanded(left), without(...gone));
  }
  // A copy's point is its place: deleting it deletes the copy.
  const points = new Uint8Array(mixed().pointCount);
  points[3] = 1;
  const left = deleteElements(mixed(), "point", points);
  holds(left, [wedge, solid]);
  assert.deepEqual(expanded(left), without(1));
  const kept = deleteElements(mixed(), "primitive", mask(1), { keepPoints: true });
  assert.equal(kept.pointCount, mixed().pointCount);
  assert.deepEqual(expanded(kept), without(1));
});

test("pieces take their own shapes and merge back to one of each", () => {
  const pieces = splitPieces(mixed(), { kind: "primitive" });
  [[], [solid], [], [wedge], [], [solid]].forEach((shapes, index) => holds(pieces[index], shapes));
  const joined = mergePieces(pieces, mixed());
  holds(joined, [solid, wedge, solid]);
  assert.deepEqual(expanded(joined), hand());
  const connected = splitPieces(mixed(), { kind: "connected" });
  assert.deepEqual(connected.flatMap(expanded), hand());
  const keyed = fillAttribute(mixed(), { level: "primitive", name: "id", type: "integer" }, (primitive) => primitive % 2);
  const [even, odd] = splitPieces(keyed, { kind: "attribute", attribute: "id" });
  holds(even, []);
  holds(odd, [solid, wedge, solid]);
  holds(mergePieces([], mixed()), []);
});

test("Rebuild gives each new primitive its source's copy, repeated or reordered", () => {
  const source = mixed();
  const rebuild = new Rebuild(source, 3);
  rebuild.addSourcePoints();
  for (const primitive of [5, 3, 5])
    rebuild.addPrimitive(primitive, [source.topology.vertexPoints[source.topology.offsets[primitive]]], [{ a: 0, b: 0, u: 0 }]);
  const built = rebuild.build();
  holds(built, [solid, wedge, solid]);
  assert.deepEqual(expanded(built), [5, 3, 5].map((primitive) => hand()[primitive]));
});

test("groups and attribute edits keep every copy", () => {
  let geometry = mixed();
  geometry = createGroup(geometry, { name: "near", level: "primitive", bounds: { size: [1, 1, 1], center: [10, 0, 0] } });
  assert.deepEqual([...geometry.primitiveGroups.near], [0, 1, 0, 0, 0, 0]);
  geometry = fillAttribute(geometry, { level: "primitive", name: "w", type: "float" }, () => 1);
  geometry = promoteAttribute(geometry, { name: "w", from: "primitive", to: "detail", reduction: "max" });
  geometry = removeDetail(setDetail(geometry, "note", 1), "note");
  geometry = removeAttribute(fillAttribute(geometry, { level: "point", name: "v", type: "float" }, () => 1), "point", "v");
  holds(geometry, [solid, wedge, solid]);
  assert.deepEqual(expanded(geometry), hand());
});

test("Copy to Points on a packed source gives the flat copies, one shape still", () => {
  const source = packedGeometry([copy(solid, [1, 0, 0], SKEW)]);
  const target = face([[0, 0, 0], [5, 0, 0], [0, 5, 2]]);
  const copies = copyToPoints(source, target);
  holds(copies, [solid, solid, solid]);
  const corners = expanded(source)[0];
  assert.deepEqual(
    expanded(copies),
    [[0, 0, 0], [5, 0, 0], [0, 5, 2]].map((to) => corners.map((corner) => corner.map((value, axis) => value + to[axis]))),
  );
});

test("a flat shape is carried as a solid one is", () => {
  const merged = mergeGeometries([packedGeometry([copy(flat, [1, 1, 0])], {}, 2), packedGeometry([copy(flat, [3, 1, 0])], {}, 2)]);
  holds(merged, [flat, flat]);
  assert.equal(merged.point.P.size, 2);
});
