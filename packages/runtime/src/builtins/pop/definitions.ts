import {
  checkParticleContract,
  type Geometry,
  type NodeDefinition,
  type NodeExecutionContext,
} from "@cascade/contracts";

import {
  ParticleState,
  accumulateForce,
  clearForce,
  forceAttribute,
  checkpointAtOrBefore,
  offerCheckpoint,
  attract,
  buildTrails,
  flowField,
  drag,
  emptyParticleGeometry,
  gravity,
  noiseField,
  separation,
  step,
  trailFrame,
  type ParticleForce,
  type TrailFrame,
} from "../../pop/index.js";
import type { DefinitionNodeRegistration } from "../../types.js";
import { gateVolumes } from "../volumeGate.js";

/**
 * `cascade.pop.*` - the minimum useful particle set.
 *
 * Step 2 of `PLAN particles.md`, and the step that carries the risk: a source,
 * a solver, and forces, on **re-simulation only**. There is no cache. The plan
 * argues for that order - re-simulation from the start frame is the definition
 * of correctness, and a cache is an accelerator holding nothing re-simulation
 * would not have produced, so it is built second and can be cleared at any
 * time without changing a result.
 *
 * The arithmetic lives in `packages/runtime/src/pop`, deliberately: these
 * nodes are thin, the risk is in the stepping, and the stepping is testable
 * without a graph.
 */

const sourceDefinition = {
  apiVersion: 1,
  label: "POP Source",
  description: "Birth particles from a geometry's points.",
  category: "generate",
  tags: ["particles", "birth", "emit", "points"],
  icon: "Sparkles",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry" },
    particles: { kind: "data", type: "geometry" },
  },
  outputs: { geometry: { kind: "data", type: "geometry" } },
  props: {
    impulse: { type: "int", default: 8, min: 0, max: 100000, description: "Particles born per frame." },
    life: { type: "float", default: 3, min: 0, max: 3600, step: 0.1, description: "Seconds a particle lives." },
    lifevar: { type: "float", default: 0.3, min: 0, max: 1, step: 0.01, description: "Random variation of the lifetime, 0..1 of the life." },
    velocity: { type: "vec2", default: [0, 0], description: "Starting velocity of each particle (x, y)." },
    seed: { type: "int", default: 7, min: 0, max: 999999, description: "Seed for the random choices; the same seed gives the same particles." },
  },
} as const satisfies NodeDefinition;

/** HSV in, RGB out. Written here rather than imported because a colour
 *  conversion is four lines and an import across package boundaries for four
 *  lines is worse. */
function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const turn = ((h % 1) + 1) % 1;
  const sector = turn * 6;
  const c = v * s;
  const x = c * (1 - Math.abs((sector % 2) - 1));
  const m = v - c;
  const rgb: [number, number, number] =
    sector < 1 ? [c, x, 0] :
    sector < 2 ? [x, c, 0] :
    sector < 3 ? [0, c, x] :
    sector < 4 ? [0, x, c] :
    sector < 5 ? [x, 0, c] : [c, 0, x];
  return [rgb[0] + m, rgb[1] + m, rgb[2] + m];
}

/** A hash rather than a stream, so a birth is a pure function of `(seed, id)`
 *  and re-simulating reproduces the same particles. */
function birthRandom(seed: number, sample: number): number {
  const n = Math.sin(seed * 12.9898 + sample * 78.233) * 43758.5453;
  return n - Math.floor(n);
}

function executeSource(
  context: NodeExecutionContext<typeof sourceDefinition>,
): void {
  const props = context.props;
  const incoming = context.inputs.particles;
  const state = incoming
    ? ParticleState.fromGeometry(incoming)
    : ParticleState.fromGeometry(emptyParticleGeometry(2));

  const from = context.inputs.geometry;
  const available = from ? from.pointCount : 0;
  const born = available === 0 ? 0 : Math.min(props.impulse, available);
  if (born === 0) {
    context.outputs.geometry.set(state.toGeometry());
    return;
  }

  const size = state.size;
  const position = new Float64Array(born * size);
  const velocity = new Float32Array(born * size);
  const life = new Float32Array(born);
  const source = from!.point.P!;

  for (let index = 0; index < born; index += 1) {
    // Spread across the source's points rather than taking the first N, so a
    // small impulse from a large source still samples the whole shape.
    const pick = available === born ? index : Math.floor((index / born) * available);
    for (let component = 0; component < size; component += 1) {
      position[index * size + component] =
        Number((source.data as ArrayLike<number>)[pick * source.size + component] ?? 0);
      velocity[index * size + component] = props.velocity[component] ?? 0;
    }
    // Keyed on the id this particle is about to get, so the same particle gets
    // the same life however many times the frame is re-simulated.
    const jitter = birthRandom(props.seed, state.nextId + index);
    life[index] = props.life * (1 - props.lifevar * jitter);
  }

  context.outputs.geometry.set(state.born({ position, velocity, life }).toGeometry());
}

const solverDefinition = {
  apiVersion: 1,
  label: "POP Solver",
  description: "Advance a particle system by one timestep.",
  category: "generate",
  tags: ["particles", "step", "forces", "integrate"],
  icon: "Play",
  runsOn: "portable",
  inputs: { particles: { kind: "data", type: "geometry" } },
  outputs: { geometry: { kind: "data", type: "geometry" } },
  props: {
    /**
     * Where the timestep comes from. Marcus's ruling, 2026-09-09: *"Let the
     * user choose nodes fixed or variable."*
     *
     * `fixed` is the default on the ordinary grounds that the safer of two
     * behaviours is the one you get without asking - a simulation whose result
     * depends on a playback setting is not reproducible from the document
     * alone. With `fps` the render rate becomes part of what determines the
     * output, which is correct for a mode called variable and must not be
     * silent: it belongs in the cache key, and `cascade check` should say so.
     */
    timestep_mode: {
      description: "Fixed gives the same result from the document alone; Variable follows the render rate.",
      type: "string",
      default: "fixed",
      control: "select",
      options: [
        { value: "fixed", label: "Fixed - reproducible from the document" },
        { value: "fps", label: "Variable - derived from the render rate" },
      ],
    },
    timestep: { type: "float", default: 1 / 24, min: 1 / 240, max: 1, step: 1 / 240, description: "Seconds per step in Fixed mode." },
    maxspeed: { type: "float", default: 0, min: 0, max: 10000, step: 0.5, description: "Speed limit for particles; 0 means none." },
    force: { type: "vec2", default: [0, 0], description: "Constant force applied to every particle (x, y), such as gravity or wind." },
    airresist: { type: "float", default: 0, min: 0, max: 20, step: 0.05, description: "Drag that slows particles; 0 is none." },
  },
} as const satisfies NodeDefinition;

export function executeSolver(
  context: NodeExecutionContext<typeof solverDefinition>,
): void {
  const props = context.props;
  const incoming = context.inputs.particles;
  if (!incoming) {
    context.outputs.geometry.set(emptyParticleGeometry(2));
    return;
  }

  const state = ParticleState.fromGeometry(incoming);
  const forces: ParticleForce[] = [];
  /**
   * Whatever the force nodes upstream accumulated, first.
   *
   * This is the half that makes a network of forces work: they add to a `force`
   * attribute and move nothing, and integration happens **once**, here. The
   * solver then clears the attribute, so a step never inherits the previous
   * step's forces — a leak there would make a simulation accelerate for
   * reasons nothing in the graph explains.
   */
  forces.push(forceAttribute(incoming));
  if (props.force[0] !== 0 || props.force[1] !== 0) forces.push(gravity(props.force));
  if (props.airresist > 0) forces.push(drag(props.airresist));

  context.outputs.geometry.set(
    clearForce(
      step(state, forces, {
        timestep: props.timestep,
        ...(props.maxspeed > 0 ? { maxSpeed: props.maxspeed } : {}),
      }).toGeometry(),
    ),
  );
}

const noiseForceDefinition = {
  apiVersion: 1,
  label: "POP Noise Force",
  description: "Push particles along a heading read from a noise field.",
  category: "generate",
  tags: ["particles", "turbulence", "flow", "wind", "noise"],
  icon: "Wind",
  runsOn: "portable",
  inputs: { particles: { kind: "data", type: "geometry" } },
  outputs: { geometry: { kind: "data", type: "geometry" } },
  props: {
    amplitude: { type: "float", default: 6, min: 0, max: 500, step: 0.5, description: "Strength of the push." },
    frequency: { type: "float", default: 0.3, min: 0.001, max: 10, step: 0.01, description: "Size of the noise field: lower values give broader flow." },
    evolve: { type: "float", default: 0, min: -1000, max: 1000, step: 0.01, description: "How fast the noise field changes over time, in turns per second." },
    timestep: { type: "float", default: 1 / 24, min: 1 / 240, max: 1, step: 1 / 240, description: "Seconds per step." },
    seed: { type: "int", default: 7, min: 0, max: 999999, description: "Seed for the noise field." },
  },
} as const satisfies NodeDefinition;

/**
 * Accumulates into `force` and moves nothing — Houdini's POP model.
 *
 * Changed 2026-09-09, and it is a correctness fix rather than a refinement.
 * This node used to call `step()`, which integrates. Chain two force nodes
 * inside a `cascade.core.Feedback` and time then advances **twice per step**:
 * the particles travel further than the timestep says, reordering nodes that
 * ought to commute changes the result, and nothing reports anything. That is
 * unreadable from a picture, so the model has to be right rather than tested.
 */
export function executeNoiseForce(
  context: NodeExecutionContext<typeof noiseForceDefinition>,
): void {
  const incoming = context.inputs.particles;
  if (!incoming) {
    context.outputs.geometry.set(emptyParticleGeometry(2));
    return;
  }
  const props = context.props;
  const state = ParticleState.fromGeometry(incoming);
  context.outputs.geometry.set(
    accumulateForce(
      incoming,
      noiseField({
        seed: props.seed,
        frequency: props.frequency,
        amplitude: props.amplitude,
        evolve: props.evolve,
      }).accelerate(state, state.size),
      state.size,
    ),
  );
}

const separateDefinition = {
  apiVersion: 1,
  label: "POP Separate",
  description: "Push neighbours apart within a radius.",
  category: "generate",
  tags: ["particles", "spacing", "repel", "neighbours"],
  icon: "Move3d",
  runsOn: "portable",
  inputs: { particles: { kind: "data", type: "geometry" } },
  outputs: { geometry: { kind: "data", type: "geometry" } },
  props: {
    radius: { type: "float", default: 0.5, min: 0, max: 100, step: 0.01, description: "Particles closer than this push each other apart." },
    strength: { type: "float", default: 4, min: 0, max: 500, step: 0.1, description: "How hard neighbours push apart." },
    timestep: { type: "float", default: 1 / 24, min: 1 / 240, max: 1, step: 1 / 240, description: "Seconds per step." },
  },
} as const satisfies NodeDefinition;

export function executeSeparate(
  context: NodeExecutionContext<typeof separateDefinition>,
): void {
  const incoming = context.inputs.particles;
  if (!incoming) {
    context.outputs.geometry.set(emptyParticleGeometry(2));
    return;
  }
  const props = context.props;
  const state = ParticleState.fromGeometry(incoming);
  context.outputs.geometry.set(
    accumulateForce(
      incoming,
      separation({ radius: props.radius, strength: props.strength }).accelerate(
        state,
        state.size,
      ),
      state.size,
    ),
  );
}

/**
 * `cascade.pop.FieldForce` — the flow field, as a node.
 *
 * Extracted from `pop.Simulate`'s `field_*` props on 2026-09-09 so that the
 * force which actually makes the calligraphy is a node you can see inside the
 * container, reorder, and drive from a ramp. Two components, and they are the
 * whole effect: `normal` pulls along the field's `N` toward the spine of the
 * type, `tangential` pushes perpendicular to it, around the outline. The
 * balance between them is what turns a hairball into a stroke.
 *
 * `level` and `hold` are the reason the lines follow the letters rather than
 * collapsing onto them: instead of climbing to the field's peak, a particle
 * holds a chosen contour. Marcus's own note on wanting this: *"we want the
 * lines to extend and really flow around the letters, creating an elegant
 * calligraphy… not hairballs or knots."*
 */
const fieldForceDefinition = {
  apiVersion: 1,
  label: "POP Field Force",
  description:
    "Pull particles along a field's gradient and around its contours. The calligraphy force.",
  category: "generate",
  tags: ["particles", "field", "contour", "tangent", "attract"],
  icon: "Waves",
  runsOn: "portable",
  inputs: {
    particles: { kind: "data", type: "geometry" },
    /** The field: points carrying `N` (the gradient) and optionally `level`. */
    field: { kind: "data", type: "geometry" },
  },
  outputs: { geometry: { kind: "data", type: "geometry" } },
  props: {
    normal: {
      type: "float",
      default: 0,
      min: -100000,
      max: 100000,
      label: "Normal",
      description: "Along N, toward the spine. Negative pushes away.",
    },
    tangential: {
      type: "float",
      default: 2600,
      min: -100000,
      max: 100000,
      label: "Tangential",
      description: "Perpendicular to N, around the outline. Sign picks the direction.",
    },
    radius: {
      type: "float",
      default: 20,
      min: 0,
      max: 10000,
      label: "Radius",
      description: "How far a field sample reaches.",
    },
    level: {
      type: "float",
      default: 0.28,
      min: 0,
      max: 1,
      step: 0.01,
      label: "Level",
      description: "The contour to hold, rather than climbing to the peak.",
    },
    hold: {
      type: "float",
      default: 5200,
      min: 0,
      max: 100000,
      label: "Hold",
      description: "How hard to hold that contour.",
    },
  },
} as const satisfies NodeDefinition;

export function executeFieldForce(
  context: NodeExecutionContext<typeof fieldForceDefinition>,
): void {
  const incoming = context.inputs.particles;
  if (!incoming) {
    context.outputs.geometry.set(emptyParticleGeometry(2));
    return;
  }
  const flow = context.inputs.field;
  const props = context.props;
  // An absent or empty optional field contributes nothing. A present nonempty
  // field without directions is malformed, not equivalent to no field.
  if (!flow || flow.pointCount === 0 || (props.normal === 0 && props.tangential === 0)) {
    context.outputs.geometry.set(incoming);
    return;
  }
  if (!flow.point.N)
    throw new Error(
      `${context.nodeId}.field requires point attribute N when the field contains points`,
    );
  const state = ParticleState.fromGeometry(incoming);
  context.outputs.geometry.set(
    accumulateForce(
      incoming,
      flowField({
        positions: flow.point.P!.data as ArrayLike<number>,
        positionSize: flow.point.P!.size,
        directions: flow.point.N.data as ArrayLike<number>,
        ...(flow.point.level && flow.point.level.storage !== "string"
          ? { levels: flow.point.level.data as ArrayLike<number> }
          : {}),
        count: flow.pointCount,
        normal: props.normal,
        tangential: props.tangential,
        radius: props.radius,
        level: props.level,
        hold: props.hold,
      }).accelerate(state, state.size),
      state.size,
    ),
  );
}

/**
 * `cascade.pop.Trail` — trails from a Feedback container's history.
 *
 * The node that makes the network version of the piece possible at all. A trail
 * needs the *frames*, and a node downstream of a simulation sees one — which
 * draws nothing. `cascade.core.Feedback` keeps a bounded history for exactly
 * this, and this node consumes it.
 *
 * The parameter names are Houdini's Trail SOP: `result`, `length`,
 * `increment`, `velocityscale`.
 */
const trailDefinition = {
  apiVersion: 1,
  label: "POP Trail",
  description: "Build trails from a Feedback container's history.",
  category: "generate",
  tags: ["particles", "lines", "history", "polylines", "streaks"],
  icon: "Activity",
  runsOn: "portable",
  inputs: {
    /** The container's `history` output: every kept step, oldest first. */
    history: { kind: "data", type: "array" },
    /** The current state, for `preserve` and for the newest point of each trail. */
    particles: { kind: "data", type: "geometry" },
  },
  outputs: { geometry: { kind: "data", type: "geometry" } },
  props: {
    result: {
      description: "Polylines makes one line per particle; Preserve passes the points through.",
      type: "string",
      default: "polylines",
      control: "select",
      options: [
        { value: "polylines", label: "Polylines - one line per particle" },
        { value: "preserve", label: "Preserve - pass the points through" },
      ],
      label: "Result",
    },
    length: { type: "int", default: 12, min: 1, max: 100000, label: "Length", description: "Frames of history in each trail." },
    increment: { type: "int", default: 1, min: 1, max: 1000, label: "Increment", description: "Use every nth frame of history." },
    velocityscale: { type: "float", default: 1, min: 0, max: 100, step: 0.01, label: "Velocity Scale", description: "Scales how far each trail point is stretched along the particle's velocity." },
  },
} as const satisfies NodeDefinition;

export function executeTrail(
  context: NodeExecutionContext<typeof trailDefinition>,
): void {
  const current = context.inputs.particles;
  if (!current) {
    context.outputs.geometry.set(emptyParticleGeometry(2));
    return;
  }
  const history = (context.inputs.history ?? []) as readonly unknown[];
  const frames: TrailFrame[] = [];
  for (const [index, entry] of history.entries()) {
    if (typeof entry !== "object" || entry === null || (entry as Geometry).kind !== "geometry")
      throw new Error(`${context.nodeId}.history[${index}] must be particle geometry`);
    const violations = checkParticleContract(entry as Geometry);
    if (violations.length > 0)
      throw new Error(
        `${context.nodeId}.history[${index}] is not particle geometry: ${violations
          .map((violation) => violation.reason)
          .join("; ")}`,
      );
    frames.push(trailFrame(entry as Geometry));
  }
  const props = context.props;
  context.outputs.geometry.set(
    buildTrails(frames, current, {
      result: props.result === "preserve" ? "preserve" : "polylines",
      length: props.length,
      increment: props.increment,
      velocityscale: props.velocityscale,
    }),
  );
}

const simulateDefinition = {
  apiVersion: 1,
  label: "POP Simulate",
  description: "Re-simulate a particle system from frame zero to this frame.",
  category: "generate",
  tags: ["particles", "forces", "flow", "trails", "simulation", "reference"],
  icon: "Rewind",
  runsOn: "portable",
  inputs: {
    /** Where particles are born. Its points are the birth positions. */
    geometry: { kind: "data", type: "geometry" },
    /** The frame to simulate up to. Drive it with `$F`. An input rather than
     *  a prop because the whole node is a function of it, and because a node
     *  that read the clock itself would be the thing `AGENTS.md` forbids. */
    frame: { kind: "data", type: "float", default: 1 },
    /**
     * Points particles are drawn toward. Houdini's POP Attract.
     *
     * **Geometry rather than an image, and that was a correction.** The
     * original piece renders its word to a canvas, blurs it, reads the pixels
     * back and takes central differences — so its target really is a raster
     * field, and an `image` input was the first thing tried here. It was wrong
     * for this node: decoding an image needs a capability, the media
     * capability hands back a host-specific lease rather than a portable
     * raster, and a POP node doing IO stops being the pure arithmetic that
     * makes it cook identically in both hosts.
     *
     * So the rasterising belongs upstream, in whatever node knows about text
     * or photographs, and what reaches the solver is a set of target points.
     * `fieldForce` in `pop/forces.ts` still takes a sampled raster for a node
     * that has one; this input is the composable half.
     */
    attract: { kind: "data", type: "geometry" },
    /**
     * A flow field, as points carrying `N`.
     *
     * Marcus's description of the original: *"a delicate balance between a
     * force pulling the particles towards the centre spine of the type and
     * tangentially around their outlines."* This is that field — the gradient
     * of a BLURRED letterform, whose ridge runs down each stroke's middle, so
     * the gradient points at the spine and its perpendicular runs along the
     * outline. `field_normal` and `field_tangential` are the two halves of the
     * balance.
     */
    field: { kind: "data", type: "geometry" },
  },
  outputs: {
    /** The particles, one point each. */
    geometry: { kind: "data", type: "geometry" },
    /**
     * The trails, one open polyline per particle.
     *
     * Emitted here rather than by a standalone `Trail` node, and that is a
     * consequence of re-simulation rather than a shortcut. Houdini's Trail SOP
     * reads a rolling window the cook already holds, because Houdini's cook is
     * stateful; Cascade's node is a pure function of its inputs, so a
     * standalone `Trail` can only see the frame on its port — one frame, which
     * draws nothing. This node replays every frame from zero, so it has the
     * whole history for free, and a node that draws nothing would be worse than
     * no node.
     *
     * When `CookScheduler` owns the rolling window the plan describes,
     * `cascade.pop.Trail` becomes a real node and this output stays as the
     * cheap path. The parameters are Houdini's either way.
     */
    trails: { kind: "data", type: "geometry" },
  },
  props: {
    /** Frames of history in the trails. Houdini's Trail `length`. */
    trail_length: { type: "int", default: 14, min: 1, max: 500, description: "Frames of history in the trails." },
    /** Use every nth frame. Houdini's `increment`. */
    trail_increment: { type: "int", default: 1, min: 1, max: 32, description: "Use every nth frame of history in the trails." },
    /**
     * Re-simulation, and why this is the first implementation rather than a
     * placeholder for a cached one.
     *
     * `PLAN particles.md`: re-simulation from the start frame is the
     * *definition* of correctness, and a cache is an accelerator holding
     * nothing re-simulation would not have produced. So this node is the
     * reference: it reads a frame, replays every step from zero, and depends on
     * no state whatsoever. Scrubbing is O(frame) and that is the honest cost —
     * a checkpoint cache makes it fast later without changing a single output,
     * which is exactly the property a cache should have.
     */
    substeps: { type: "int", default: 1, min: 1, max: 32, description: "Simulation steps per frame; more is steadier and slower." },
    timestep: { type: "float", default: 1 / 24, min: 1 / 240, max: 1, step: 1 / 240, description: "Seconds per frame of simulation." },
    /** Per frame, as on Source. */
    impulse: { type: "int", default: 6, min: 0, max: 100000, description: "Particles born per frame." },
    life: { type: "float", default: 4, min: 0, max: 3600, step: 0.1, description: "Seconds a particle lives." },
    lifevar: { type: "float", default: 0.4, min: 0, max: 1, step: 0.01, description: "Random variation of the lifetime, 0..1 of the life." },
    force: { type: "vec2", default: [0, 0], description: "Constant force applied to every particle (x, y)." },
    airresist: { type: "float", default: 0.4, min: 0, max: 20, step: 0.05, description: "Drag that slows particles; 0 is none." },
    noise_amplitude: { type: "float", default: 14, min: 0, max: 500, step: 0.5, description: "Strength of the noise push." },
    noise_frequency: { type: "float", default: 0.02, min: 0.001, max: 10, step: 0.001, description: "Size of the noise field: lower values give broader flow." },
    /** Turns per second of field evolution. */
    noise_evolve: { type: "float", default: 0.08, min: -10, max: 10, step: 0.01, description: "Turns per second of change in the noise field." },
    /** Toward the spine, up the field's gradient. */
    field_normal: { type: "float", default: 0, min: -20000, max: 20000, step: 1, description: "Force toward the spine of the field, up its gradient." },
    /** Around the outline, perpendicular to the gradient. Sign picks which way. */
    field_tangential: { type: "float", default: 0, min: -20000, max: 20000, step: 1, description: "Force around the outline, perpendicular to the gradient; the sign sets the direction." },
    /** Field samples beyond this are ignored, and it is the grid's cell size. */
    field_radius: { type: "float", default: 24, min: 0.5, max: 2000, step: 0.5, description: "Field samples beyond this distance are ignored; also the grid cell size." },
    /**
     * The contour to hold, as a field level 0..1, with `field_hold` as how
     * firmly.
     *
     * Marcus: *"the lines flow tangentially around the letters in a bundle …
     * loosely describing the type."* A bundle is a contour, so holding a level
     * and letting the tangent carry particles round it is the mechanism —
     * pulling them to the spine instead collapses each letter to a point, and
     * pure tangential flow lets every particle converge onto one level set.
     */
    field_level: { type: "float", default: 0.35, min: 0, max: 1, step: 0.01, description: "Contour of the field to hold, 0..1." },
    field_hold: { type: "float", default: 0, min: 0, max: 40000, step: 10, description: "How firmly particles are held to the field level." },
    /**
     * Scatter births across this box instead of on the source geometry's
     * points, `[minX, minY, maxX, maxY]`. All zero uses the points.
     *
     * Houdini's POP Source has the same choice — *Scatter onto Surface* against
     * *Points* — and Marcus's note is that the original spawns *around* the
     * type rather than on it: *"The particles should spawn in the area around
     * the type … and then the forces should drag them around."* Birthing on
     * the letterforms puts every particle where it is already going, so
     * nothing travels and the field has nothing to reveal.
     */
    birth_area: { type: "vec4", default: [0, 0, 0, 0], description: "Scatter births across this box [minX, minY, maxX, maxY] instead of on the source points; all zero uses the points." },
    /**
     * A colour per particle, drawn at birth and fixed for its life.
     *
     * Hashed on the id, so the same particle gets the same colour however many
     * times the frame is re-simulated — a colour drawn from a stream would
     * change on every scrub, which reads as the render being unstable.
     *
     * `[from, to]` in turns around the wheel. Equal values give one hue; a
     * narrow span is usually what a piece wants, because a full-spectrum
     * random set reads as a test pattern rather than as a palette.
     */
    birth_hue: { type: "vec2", default: [0, 0], min: 0, max: 1, step: 0.01, description: "Hue range for each particle's colour at birth, [from, to] in turns round the colour wheel." },
    birth_saturation: { type: "float", default: 0.6, min: 0, max: 1, step: 0.01, description: "Saturation of the birth colour, 0..1." },
    birth_value: { type: "float", default: 1, min: 0, max: 1, step: 0.01, description: "Brightness of the birth colour, 0..1." },
    /** How hard the targets pull. Houdini's POP Attract strength. */
    attract_amplitude: { type: "float", default: 0, min: 0, max: 20000, step: 1, description: "How hard the attract targets pull." },
    /** Beyond this distance a target is ignored, which is what keeps the pull
     *  local and the cost bounded. 0 means every target pulls every particle. */
    attract_radius: { type: "float", default: 60, min: 0, max: 5000, step: 1, description: "Targets beyond this distance are ignored; 0 lets every target pull every particle." },
    separate_radius: { type: "float", default: 0, min: 0, max: 500, step: 0.5, description: "Particles closer than this push each other apart; 0 turns separation off." },
    separate_strength: { type: "float", default: 12, min: 0, max: 500, step: 0.5, description: "How hard neighbours push apart." },
    maxspeed: { type: "float", default: 60, min: 0, max: 10000, step: 1, description: "Speed limit for particles." },
    /** `[minX, minY, maxX, maxY]`, or all zero for open space. The original
     *  piece is toroidal. */
    wrap: { type: "vec4", default: [0, 0, 0, 0], description: "Wrap particles round this box [minX, minY, maxX, maxY]; all zero is open space." },
    seed: { type: "int", default: 7, min: 0, max: 999999, description: "Seed for the random choices; the same seed gives the same result." },
  },
} as const satisfies NodeDefinition;

/**
 * Everything that determines this simulation, as one string.
 *
 * **The whole safety argument for the checkpoint cache is here.** A key on
 * anything less than everything serves a stale state that looks plausible, and
 * a wrong particle system is indistinguishable from a different-looking one. So
 * this covers every prop the stepping reads and the *content* of every geometry
 * it reads, and it deliberately does not try to be clever: a fingerprint that
 * is cheap and complete beats one that is minimal and subtle.
 *
 * The geometries are hashed rather than counted. Counting points would miss a
 * field whose word changed from "Cascade" to "Cascada" at the same resolution —
 * same point count, different letters, and the cache would happily replay the
 * old word. Hashing is O(n) once per cook against O(n·frames) of stepping, so
 * it is not the cost that matters.
 *
 * `frame` is NOT in it, because the frame is what the cache is indexed by.
 * Putting it in the key would give every frame its own entry and no reuse,
 * which is a cache that stores everything and accelerates nothing.
 */
function simulationFingerprint(
  props: Record<string, unknown>,
  geometries: readonly (Geometry | undefined)[],
): string {
  const parts: string[] = [];
  for (const [name, value] of Object.entries(props)) {
    // trail_length and trail_increment change what is DRAWN, not what is
    // simulated, so they are excluded — including them would throw away a
    // perfectly good simulation every time the trail length was dragged,
    // which is exactly the parameter someone drags while watching.
    if (name === "trail_length" || name === "trail_increment") continue;
    parts.push(`${name}=${JSON.stringify(value)}`);
  }
  for (const geometry of geometries) {
    parts.push(geometry ? geometryFingerprint(geometry) : "none");
  }
  return parts.join("|");
}

/** A cheap content hash: counts, then every numeric attribute folded in. */
function geometryFingerprint(geometry: Geometry): string {
  let hash = 2166136261;
  const fold = (value: number) => {
    hash ^= value | 0;
    hash = Math.imul(hash, 16777619);
  };
  fold(geometry.pointCount);
  fold(geometry.primitiveCount);
  for (const [name, attribute] of Object.entries(geometry.point)) {
    for (let index = 0; index < name.length; index += 1) fold(name.charCodeAt(index));
    if (attribute.storage === "string") continue;
    const data = attribute.data as ArrayLike<number>;
    // Every value, because a field's whole meaning is its values — and this is
    // the input that changes when the word does.
    for (let index = 0; index < data.length; index += 1) fold(Math.round(Number(data[index]) * 4096));
  }
  return (hash >>> 0).toString(36);
}

export function executeSimulate(
  context: NodeExecutionContext<typeof simulateDefinition>,
): void {
  const props = context.props;
  const from = context.inputs.geometry;
  const frames = Math.max(0, Math.floor(context.inputs.frame));

  let state = ParticleState.fromGeometry(emptyParticleGeometry(2));
  // Bounded by the trail length: the whole point of a window is that it is
  // smaller than the simulation, so keeping every frame would give up the
  // property that makes trails cheaper than a state cache.
  const history: TrailFrame[] = [];
  let startFrame = 1;
  const available = from ? from.pointCount : 0;
  const source = from?.point.P;
  // Read once for the whole replay: none of these change within a cook.
  const targets = context.inputs.attract;
  const flow = context.inputs.field;
  const scatter = props.birth_area.some((value) => value !== 0)
    ? props.birth_area
    : null;
  // Scattering needs no source points: the box is the source. Requiring a
  // wired geometry to scatter inside a box would be a dependency on nothing.
  const canBirth = scatter !== null || (available > 0 && source !== undefined);
  const wrap = props.wrap.some((value) => value !== 0)
    ? ([props.wrap[0], props.wrap[1], props.wrap[2], props.wrap[3]] as const)
    : undefined;

  /** Resume early enough to replay the complete bounded trail window. A
   * checkpoint is state after its frame, so the lookup stops before the first
   * frame the trail needs to retain. */
  const fingerprint = simulationFingerprint(props as Record<string, unknown>, [from, targets, flow]);
  const keep = props.trail_length * props.trail_increment;
  const resumed = checkpointAtOrBefore(
    context.nodeId,
    fingerprint,
    Math.max(0, frames - keep),
  );
  if (resumed) {
    state = resumed.state;
    startFrame = resumed.frame + 1;
  }

  for (let frame = startFrame; frame <= frames; frame += 1) {
    if (canBirth && props.impulse > 0) {
      const born = scatter ? props.impulse : Math.min(props.impulse, available);
      const position = new Float64Array(born * 2);
      const life = new Float32Array(born);
      // Only when a span is asked for: an all-white `Cd` would still be a `Cd`,
      // and it would override the export's own stroke colour with white.
      const colours = props.birth_hue[0] !== props.birth_hue[1]
        || props.birth_saturation !== 0
        ? new Float32Array(born * 4)
        : null;
      for (let index = 0; index < born; index += 1) {
        const id = state.nextId + index;
        if (scatter) {
          // Hashed on the id, so a particle is born in the same place however
          // many times the frame is re-simulated. Two draws from one hash
          // stream would correlate x with y into a diagonal, so the second
          // takes a different sample.
          position[index * 2] = scatter[0]! + birthRandom(props.seed, id * 2) * (scatter[2]! - scatter[0]!);
          position[index * 2 + 1] = scatter[1]! + birthRandom(props.seed, id * 2 + 1) * (scatter[3]! - scatter[1]!);
        } else {
          // Walk the source's points across frames rather than restarting at
          // zero, so a small impulse eventually covers the whole shape instead
          // of birthing from the same handful of points forever.
          const pick = (frame * born + index) % available;
          const points = source!.data as ArrayLike<number>;
          position[index * 2] = Number(points[pick * source!.size] ?? 0);
          position[index * 2 + 1] = Number(points[pick * source!.size + 1] ?? 0);
        }
        const jitter = birthRandom(props.seed, id);
        life[index] = props.life * (1 - props.lifevar * jitter);
        if (colours) {
          // A third hash sample, distinct from the two the scatter uses and
          // the one the life uses: drawing twice from the same sample would
          // correlate a particle's colour with where it was born.
          const hue = props.birth_hue[0]!
            + birthRandom(props.seed, id * 4 + 3) * (props.birth_hue[1]! - props.birth_hue[0]!);
          const [r, g, b] = hsvToRgb(hue, props.birth_saturation, props.birth_value);
          colours[index * 4] = r;
          colours[index * 4 + 1] = g;
          colours[index * 4 + 2] = b;
          colours[index * 4 + 3] = 1;
        }
      }
      state = state.born({ position, life, ...(colours ? { colour: colours } : {}) });
    }

    const forces: ParticleForce[] = [];
    if (props.force[0] !== 0 || props.force[1] !== 0) forces.push(gravity(props.force));
    if (props.airresist > 0) forces.push(drag(props.airresist));
    if (props.noise_amplitude > 0) {
      forces.push(noiseField({
        seed: props.seed,
        frequency: props.noise_frequency,
        amplitude: props.noise_amplitude,
        // Derived from the frame the caller stated, not from a clock — which
        // is what keeps the whole node a pure function of `frame`.
        evolve: frame * props.timestep * props.noise_evolve,
      }));
    }
    if (flow && flow.pointCount > 0 && flow.point.N
        && (props.field_normal !== 0 || props.field_tangential !== 0)) {
      forces.push(flowField({
        positions: flow.point.P!.data as ArrayLike<number>,
        positionSize: flow.point.P!.size,
        directions: flow.point.N.data as ArrayLike<number>,
        ...(flow.point.level && flow.point.level.storage !== "string"
          ? { levels: flow.point.level.data as ArrayLike<number> }
          : {}),
        count: flow.pointCount,
        normal: props.field_normal,
        tangential: props.field_tangential,
        radius: props.field_radius,
        level: props.field_level,
        hold: props.field_hold,
      }));
    }
    if (targets && targets.pointCount > 0 && props.attract_amplitude > 0) {
      forces.push(attract({
        targets: targets.point.P!.data as ArrayLike<number>,
        targetSize: targets.point.P!.size,
        targetCount: targets.pointCount,
        amplitude: props.attract_amplitude,
        radius: props.attract_radius,
      }));
    }
    if (props.separate_radius > 0) {
      forces.push(separation({
        radius: props.separate_radius,
        strength: props.separate_strength,
      }));
    }

    for (let substep = 0; substep < props.substeps; substep += 1) {
      state = step(state, forces, {
        timestep: props.timestep / props.substeps,
        ...(props.maxspeed > 0 ? { maxSpeed: props.maxspeed } : {}),
        ...(wrap ? { wrap } : {}),
      });
    }

    history.push({
      id: Int32Array.from(state.id),
      position: Float64Array.from(state.position),
      size: state.size,
    });
    if (history.length > keep) history.splice(0, history.length - keep);

    offerCheckpoint(context.nodeId, fingerprint, frame, state);
  }

  const geometry = state.toGeometry();
  context.outputs.geometry.set(geometry);
  context.outputs.trails.set(
    buildTrails(history, geometry, {
      result: "polylines",
      length: props.trail_length,
      increment: props.trail_increment,
    }),
  );
}

const simulateRegistration = {
  kind: "definition-v1",
  moduleId: "cascade.pop.Simulate",
  definition: simulateDefinition,
  loadExecute: async () => executeSimulate,
} satisfies DefinitionNodeRegistration<typeof simulateDefinition>;

const sourceRegistration = {
  kind: "definition-v1",
  moduleId: "cascade.pop.Source",
  definition: sourceDefinition,
  loadExecute: async () => executeSource,
} satisfies DefinitionNodeRegistration<typeof sourceDefinition>;

export const solverRegistration = {
  kind: "definition-v1",
  moduleId: "cascade.pop.Solver",
  definition: solverDefinition,
  loadExecute: async () => executeSolver,
} satisfies DefinitionNodeRegistration<typeof solverDefinition>;

export const noiseForceRegistration = {
  kind: "definition-v1",
  moduleId: "cascade.pop.NoiseForce",
  definition: noiseForceDefinition,
  loadExecute: async () => executeNoiseForce,
} satisfies DefinitionNodeRegistration<typeof noiseForceDefinition>;

export const separateRegistration = {
  kind: "definition-v1",
  moduleId: "cascade.pop.Separate",
  definition: separateDefinition,
  loadExecute: async () => executeSeparate,
} satisfies DefinitionNodeRegistration<typeof separateDefinition>;

const fieldForceRegistration = {
  kind: "definition-v1",
  moduleId: "cascade.pop.FieldForce",
  definition: fieldForceDefinition,
  loadExecute: async () => executeFieldForce,
} satisfies DefinitionNodeRegistration<typeof fieldForceDefinition>;

const trailRegistration = {
  kind: "definition-v1",
  moduleId: "cascade.pop.Trail",
  definition: trailDefinition,
  loadExecute: async () => executeTrail,
} satisfies DefinitionNodeRegistration<typeof trailDefinition>;

export const popNodeRegistrations: readonly DefinitionNodeRegistration[] = gateVolumes([
  simulateRegistration,
  sourceRegistration,
  solverRegistration,
  noiseForceRegistration,
  separateRegistration,
  fieldForceRegistration,
  trailRegistration,
]);

/** `[moduleId, definition]` pairs, for a host building a node palette. The
 *  same shape `geoNodeDefinitions` has, so Studio's library builder needs no
 *  second branch. */
export const popNodeDefinitions = Object.freeze([
  ["cascade.pop.Simulate", simulateDefinition],
  ["cascade.pop.Source", sourceDefinition],
  ["cascade.pop.Solver", solverDefinition],
  ["cascade.pop.NoiseForce", noiseForceDefinition],
  ["cascade.pop.Separate", separateDefinition],
  ["cascade.pop.FieldForce", fieldForceDefinition],
  ["cascade.pop.Trail", trailDefinition],
] as const);
