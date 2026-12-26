import {
  checkParticleContract,
  type Geometry,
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
import type {
  fieldForceDefinition,
  noiseForceDefinition,
  separateDefinition,
  simulateDefinition,
  solverDefinition,
  sourceDefinition,
  trailDefinition,
} from "./definitions.js";

/** The bodies of the particle nodes, loaded on the first cook. */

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

export function executeSource(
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
