import assert from "node:assert/strict";
import test from "node:test";

import { builtinNodeRegistrations } from "../dist/builtins/index.js";
import { loopMove } from "../dist/loopMove.js";
import { whyNotPure } from "../dist/pureNode.js";

/** Which loops can cook on a worker, and what the others say. */

const node = (id, moduleId, definition = {}, extra = {}) => ({
  id, moduleId, definition: { apiVersion: 1, runsOn: "portable", ...definition }, props: {}, bindings: {}, execute() {}, ...extra,
});
const builtin = (moduleId, extra) =>
  node(moduleId, moduleId, builtinNodeRegistrations.find((item) => item.moduleId === moduleId).definition, extra);
const each = builtin("cascade.geo.ForEach");

/** Every built-in by its answer. A new node fails here until someone has decided. */
const DECIDED = {
  yes: `
    core.Subnet core.Input core.Output core.Switch core.Merge core.Null core.Select core.Look core.Pick core.Pack
    core.Random core.Remap core.Camera core.Time core.Previous core.Frozen core.Thread
    geo.Rectangle geo.Circle geo.Transform geo.Merge geo.CopyToPoints geo.Unpack geo.FromRects geo.Box geo.Sphere
    geo.Tube geo.Torus geo.Grid geo.Normal geo.MeshCheck geo.Boolean geo.Group geo.Delete geo.Attribute geo.Material
    geo.AttributePromote geo.AttributeTransfer geo.Resample geo.Fuse geo.Clean geo.FillHoles geo.Connectivity
    geo.Measure geo.ForEach geo.Piece geo.Loop geo.LoopPiece geo.LoopEnd geo.PolyExtrude geo.Revolve geo.Mirror
    geo.Clip geo.Sweep geo.Subdivide geo.Scatter geo.Mountain geo.Bend geo.Twist geo.Taper geo.Ray geo.Reduce
    geo.Remesh geo.MeshToVolume geo.VolumeToMesh geo.VolumeReshape geo.VolumeSmooth geo.VolumeCombine
    geo.ConvertVolume geo.PointsToVolume
    math.Binary math.Unary math.Clamp math.Mix math.Compare
    pop.Simulate pop.Source pop.Solver pop.NoiseForce pop.Separate pop.FieldForce pop.Trail
    scene.Scene scene.Light assert.Equals assert.Range assert.True
    anim.Keyframes anim.Ease anim.Wiggle anim.TextAnimate anim.Sequence`,
  "is a Feedback loop": "core.Feedback",
  "keeps its value on the host": "core.Cache",
  "uses the host's assets": `
    geo.Render geo.SvgExport geo.ModelFile assert.NotBlank
    image.IccProof image.Levels image.Curves image.Mask image.SplitChannels image.MergeChannels image.Invert
    image.Feather image.Vignette image.Frame image.Crop image.Stack image.Folder image.Color image.Checkers
    image.Noise image.Ramp image.Text image.Image image.CairnAsset image.Blur image.NormalMap image.Resize
    image.Transform image.Composite image.ContactSheet image.Measure image.Diff`,
  "runs only on the server": `
    image.ExportBatch gen.Model gen.Blender
    video.Source video.Frame video.Frames video.Trim video.Concat video.Crossfade video.Retime video.Loop video.Gif
    video.PerFrame video.Encode
    audio.Source audio.Mix audio.Fade audio.Loudness audio.Mux`,
};

test("every built-in is decided: it moves, or it says why not", () => {
  const decided = Object.fromEntries(Object.entries(DECIDED).flatMap(([answer, names]) =>
    names.trim().split(/\s+/).map((name) => [`cascade.${name}`, answer])));
  const found = Object.fromEntries(builtinNodeRegistrations.map(({ moduleId }) => {
    const move = loopMove(each, [builtin(moduleId)]);
    return [moduleId, move === "yes" ? move : move.reason];
  }));
  assert.deepEqual(found, decided);
});

test("the first node that cannot move is named", () => {
  const body = [builtin("cascade.geo.Normal"), node("mine", "project.Mine"), builtin("cascade.core.Cache")];
  assert.deepEqual(loopMove(each, body), { nodeId: "mine", reason: "is a project node" });
  assert.equal(loopMove(each, []), "yes");
});

test("a Feedback loop stays on the page, around the body or inside it, though its piece can be reused", () => {
  const end = (mode) => builtin("cascade.geo.LoopEnd", { props: { mode } });
  for (const loop of [builtin("cascade.core.Feedback"), end("feedback")]) {
    const stays = { nodeId: loop.id, reason: "is a Feedback loop" };
    assert.deepEqual(loopMove(loop, []), stays);
    assert.deepEqual(loopMove(each, [loop]), stays);
    assert.equal(whyNotPure(loop), undefined);
  }
  assert.equal(loopMove(end("pieces"), [end("pieces")]), "yes");
});

test("each thing a definition can ask of the host keeps the loop on the page", () => {
  const data = (type) => ({ in: { kind: "data", type } });
  for (const [definition, reason] of [
    [{ capabilities: ["gpu"] }, "uses the host's gpu"],
    [{ optionalCapabilities: ["gpu"] }, "uses the host's gpu when there is one"],
    [{ runsOn: "browser" }, "runs only on the browser"],
    [{ source: true }, "reads from outside the graph"],
    [{ ioBound: true }, "reads from outside the graph"],
    [{ keys: ["A_KEY"] }, "needs a key"],
    [{ requires: ["tool"] }, "needs something installed"],
    [{ inputs: { in: { kind: "trigger" } } }, "has a trigger"],
    [{ outputs: data("texture") }, "works on GPU textures"],
  ])
    assert.equal(loopMove(each, [node("n", "cascade.test.N", definition)]).reason, reason);
  assert.equal(loopMove(each, [node("n", "cascade.test.N", {}, { execute: undefined })]).reason, "has no code loaded");
  const bound = { bindings: { size: { expression: "ch(\"in.size\")" } } };
  assert.equal(loopMove(each, [node("n", "cascade.test.N", { inputs: data("float") }, bound)]), "yes");
  assert.equal(loopMove(each, [node("n", "cascade.test.N", { inputs: data("bundle") }, bound)]).reason, "reads bundle fields in an expression");
});
