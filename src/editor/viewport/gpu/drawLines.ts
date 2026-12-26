/**
 * Lines and dots: each segment a capsule facing the viewer, its width in pixels,
 * a dot being one of no length. Hidden pixel by pixel where a face is nearer
 * than the middle of the line, as `shade.ts` decides it.
 */
import { BIAS, NEAR_W } from '@cascade/runtime/shade';
import { NO_POINT, SEGMENT_WORDS, type LinePack } from './packLines';
import { BUFFER, FRAGMENT, moveTo, SCENE, store, VERTEX, type Held } from './scene';

/** One geometry's lines and dots on the card. */
export interface LineMesh extends Held {
  readonly origin: LinePack['origin'];
  readonly count: number;
  readonly uniform: GPUBuffer;
  readonly bind: GPUBindGroup;
}

const LINES = /* wgsl */ `${SCENE}
struct Segment { before: u32, start: u32, end: u32, after: u32, colour: u32, width: f32 }
@group(1) @binding(0) var<uniform> view: mat4x4f;
@group(1) @binding(1) var<storage> positions: array<f32>;
@group(1) @binding(2) var<storage> segments: array<Segment>;
@group(2) @binding(0) var faces: texture_depth_2d;

struct Varying {
  @builtin(position) at: vec4f,
  // Both ends, in pixels: its own, and those of its neighbours on the path.
  @location(0) @interpolate(flat) own: vec4f,
  @location(1) @interpolate(flat) before: vec4f,
  @location(2) @interpolate(flat) after: vec4f,
  @location(3) @interpolate(flat) colour: vec4f,
  @location(4) @interpolate(flat) depths: vec2f,
  @location(5) @interpolate(flat) half: f32,
  @location(6) @interpolate(flat) joins: vec2u,
}

/** Clip x and y, w, and the view's z. */
fn corner(point: u32) -> vec4f {
  let v = view * vec4f(positions[point * 3], positions[point * 3 + 1], positions[point * 3 + 2], 1);
  let c = scene.projection * v;
  return vec4f(c.xy, c.w, v.z);
}
fn pixel(c: vec4f) -> vec2f { return vec2f(c.x / c.z + 1, 1 - c.y / c.z) * 0.5 * scene.size; }
/** Grows with distance and is linear on the screen, as in shade.ts. */
fn depth(c: vec4f) -> f32 { return select(-c.w, -1 / c.z, scene.perspective == 1); }

struct Cut { ends: vec4f, depths: vec2f, shown: bool }
/** A segment's part in the frame and \`reach\` pixels around it, or far ends would lose their place. */
fn cut(a: vec4f, b: vec4f, reach: f32) -> Cut {
  var out: Cut;
  // Software leaves out a segment with an end behind the camera.
  if (a.z <= 0 || b.z <= 0) { return out; }
  let room = 1 + 2 * reach / scene.size;
  let p = vec4f(room * a.z + a.xy, room * a.z - a.xy);
  let q = vec4f(room * b.z + b.xy, room * b.z - b.xy);
  var low = 0.0;
  var high = 1.0;
  for (var i = 0; i < 4; i++) {
    if (p[i] < 0 && q[i] < 0) { return out; }
    if (p[i] < 0) { low = max(low, p[i] / (p[i] - q[i])); }
    if (q[i] < 0) { high = min(high, p[i] / (p[i] - q[i])); }
  }
  if (low > high) { return out; }
  var from_ = a;
  var to = b;
  if (low > 0) { from_ = mix(a, b, low); }
  if (high < 1) { to = mix(a, b, high); }
  out.ends = vec4f(pixel(from_), pixel(to));
  out.depths = vec2f(depth(from_), depth(to));
  out.shown = true;
  return out;
}

@vertex fn vertex(@builtin(vertex_index) index: u32, @builtin(instance_index) instance: u32) -> Varying {
  let segment = segments[instance];
  var out: Varying;
  out.half = segment.width / 2;
  let reach = out.half + 1;
  let a = corner(segment.start);
  let b = corner(segment.end);
  let own = cut(a, b, reach + 1);
  if (!own.shown) { return out; }
  out.own = own.ends;
  out.depths = own.depths;
  if (segment.before != ${NO_POINT}u) {
    let before = cut(corner(segment.before), a, reach + 1);
    out.before = before.ends;
    out.joins.x = u32(before.shown);
  }
  if (segment.after != ${NO_POINT}u) {
    let after = cut(b, corner(segment.after), reach + 1);
    out.after = after.ends;
    out.joins.y = u32(after.shown);
  }
  out.colour = unpack4x8unorm(segment.colour);
  let along = own.ends.zw - own.ends.xy;
  let size = length(along);
  var x = vec2f(1, 0);
  if (size > 0) { x = along / size; }
  let side = vec2f(f32(index & 1), f32(index >> 1)) * 2 - 1;
  let at = select(own.ends.xy, own.ends.zw, side.x > 0) + (x * side.x + vec2f(-x.y, x.x) * side.y) * reach;
  out.at = vec4f(at.x / scene.size.x * 2 - 1, 1 - at.y / scene.size.y * 2, 0, 1);
  return out;
}

/** How far along a segment is nearest to a place, 0 to 1. */
fn nearest(ends: vec4f, at: vec2f) -> f32 {
  let along = ends.zw - ends.xy;
  let square = dot(along, along);
  if (square == 0) { return 0; }
  return clamp(dot(at - ends.xy, along) / square, 0, 1);
}
/** From there to the place. Exact at the ends, so that two that meet agree. */
fn offset(ends: vec4f, t: f32, at: vec2f) -> vec2f {
  if (t == 1) { return at - ends.zw; }
  return at - (ends.xy + (ends.zw - ends.xy) * t);
}
fn square(v: vec2f) -> f32 { return dot(v, v); }
fn away(ends: vec4f, at: vec2f) -> f32 { return square(offset(ends, nearest(ends, at), at)); }

/** The share of a pixel on this side of an edge \`reach\` from its middle, square on to \`towards\`. */
fn share(reach: f32, towards: vec2f) -> f32 {
  let a = max(abs(towards.x), abs(towards.y));
  let b = max(min(abs(towards.x), abs(towards.y)), 0.001);
  let r = max(clamp(reach, -1, 1) + vec4f(a + b, a - b, b - a, -a - b) / 2, vec4f(0));
  return clamp((r.x * r.x - r.y * r.y - r.z * r.z + r.w * r.w) / (2 * a * b), 0, 1);
}

/** The share of a pixel inside a disc, by eight upright strips. */
fn disc(from_: vec2f, reach: f32) -> f32 {
  var sum = 0.0;
  for (var i = 0; i < 8; i++) {
    let x = from_.x + (f32(i) - 3.5) / 8;
    let tall = sqrt(max(0, reach * reach - x * x));
    sum += max(0, min(from_.y + 0.5, tall) - max(from_.y - 0.5, -tall));
  }
  return sum / 8;
}

/**
 * A line one pixel wide or less, by the rule canvases have for those: each step
 * along its longer axis is shared between the two pixels nearest across it. So a
 * sloping one is lighter than its area.
 */
fn hairline(ends: vec4f, joins: vec2u, at: vec2f) -> f32 {
  let along = ends.zw - ends.xy;
  let from_ = at - ends.xy;
  let steep = abs(along.y) > abs(along.x);
  let run = select(along, along.yx, steep);
  if (run.x == 0) { return 0; }
  let place = select(from_, from_.yx, steep);
  let across = abs(place.y - place.x * run.y / run.x);
  let past = place.x * sign(run.x);
  // A free end reaches half a pixel on; one that meets another stops there.
  let round = select(vec2f(0.5 * abs(run.x) / length(run) + 0.5), vec2f(0.5), joins == vec2u(1));
  return max(0, 1 - across) * clamp(past + round.x, 0, 1) * clamp(abs(run.x) - past + round.y, 0, 1);
}

fn hidden(at: vec2f, depth: f32) -> bool {
  let sample = vec2i(floor(at * f32(scene.samples)));
  if (any(sample < vec2i(0)) || any(sample >= vec2i(textureDimensions(faces)))) { return false; }
  let stored = textureLoad(faces, sample, 0);
  if (stored == 0) { return false; }
  var face = -stored / ${NEAR_W};
  if (scene.perspective == 0) { face = -(stored - scene.depth.y) / scene.depth.x; }
  return depth > face + abs(face) * ${BIAS};
}

@fragment fn fragment(in: Varying) -> @location(0) vec4f {
  let t = nearest(in.own, in.at.xy);
  let from_ = offset(in.own, t, in.at.xy);
  let own = square(from_);
  // Of two that meet, the nearer draws the pixel, and the first where they tie:
  // a see-through path is no darker at its corners.
  if (in.joins.x == 1 && away(in.before, in.at.xy) <= own) { discard; }
  if (in.joins.y == 1 && away(in.after, in.at.xy) < own) { discard; }
  if (hidden(in.at.xy - from_, mix(in.depths.x, in.depths.y, t))) { discard; }
  var cover = 0.0;
  if (all(in.own.xy == in.own.zw)) {
    cover = disc(from_, in.half);
  } else if (in.half <= 0.5) {
    // Canvases add up the cover of thin segments that meet. Added up here, and
    // drawn once, the colour is not laid down twice.
    var bare = 1 - hairline(in.own, in.joins, in.at.xy);
    if (in.joins.x == 1) { bare *= 1 - hairline(in.before, vec2u(1), in.at.xy); }
    if (in.joins.y == 1) { bare *= 1 - hairline(in.after, vec2u(1), in.at.xy); }
    cover = (1 - bare) * in.half * 2;
  } else {
    let far = sqrt(own);
    var towards = vec2f(1, 0);
    if (far > 0) { towards = from_ / far; }
    cover = share(in.half - far, towards) - share(-in.half - far, towards);
  }
  let alpha = in.colour.a * cover;
  return vec4f(in.colour.rgb * alpha, alpha);
}
`;

export async function createLinePass(device: GPUDevice, sceneLayout: GPUBindGroupLayout, format: GPUTextureFormat) {
  const layout = device.createBindGroupLayout({
    entries: [0, 1, 2].map((binding) => ({ binding, visibility: VERTEX, buffer: { type: binding === 0 ? 'uniform' : 'read-only-storage' } })),
  });
  const facesLayout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: FRAGMENT, texture: { sampleType: 'depth' } }] });
  const module = device.createShaderModule({ code: LINES });
  const over = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } as const;
  const pipeline = await device.createRenderPipelineAsync({
    layout: device.createPipelineLayout({ bindGroupLayouts: [sceneLayout, layout, facesLayout] }),
    vertex: { module },
    fragment: { module, targets: [{ format, blend: { color: over, alpha: over } }] },
    primitive: { topology: 'triangle-strip' },
  });

  return {
    upload({ origin, positions, segments }: LinePack): LineMesh {
      const uniform = device.createBuffer({ size: 64, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
      const own = [uniform, store(device, positions), store(device, segments)];
      return {
        origin,
        count: segments.length / SEGMENT_WORDS,
        uniform,
        bind: device.createBindGroup({ layout, entries: own.map((buffer, binding) => ({ binding, resource: { buffer } })) }),
        bytes: own.reduce((sum, buffer) => sum + buffer.size, 0),
        destroy: () => own.forEach((buffer) => buffer.destroy()),
      };
    },

    place(meshes: readonly LineMesh[], view: ArrayLike<number>): void {
      const moved = new Float32Array(16);
      for (const { origin, uniform } of meshes) {
        moveTo(moved, view, origin);
        device.queue.writeBuffer(uniform, 0, moved);
      }
    },

    /** `depth` is that of the faces, 0 where there is none. */
    draw(pass: GPURenderPassEncoder, meshes: readonly LineMesh[], depth: GPUTexture): void {
      if (meshes.length === 0) return;
      pass.setPipeline(pipeline);
      pass.setBindGroup(2, device.createBindGroup({ layout: facesLayout, entries: [{ binding: 0, resource: depth.createView() }] }));
      for (const mesh of meshes) {
        pass.setBindGroup(1, mesh.bind);
        pass.draw(4, mesh.count);
      }
    },
  };
}
