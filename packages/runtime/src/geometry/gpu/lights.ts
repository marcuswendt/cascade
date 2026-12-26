/**
 * The scene's lights as the card reads them, and the shading they give. With no
 * light the faces keep their one light fixed to the camera (`drawFaces.ts`).
 *
 * Houdini's `/obj/hlight` with No Attenuation: a light is as strong at any
 * distance, and `intensity` doubles with each stop of `exposure`. Faces are
 * Lambert, lit in linear light, so one distant light of intensity 1 straight at a
 * face shows its own colour. `Ce` is added.
 * Below rough 1 a face has a highlight (GGX; 0.04 head on, a metal its own colour),
 * and a metal has nothing else. With no surroundings to mirror, a smooth metal is
 * dark away from its highlights, save under an ambient light. A spot has a hard edge at half its cone angle.
 * Nothing casts a shadow.
 */
import { LIGHT_DEFAULTS, MAX_LIGHTS, type Light } from '@cascade/contracts';

/** Numbers to a light: where it is or comes from and its kind, its colour and cone, where a spot points. */
export const LIGHT_FLOATS = 12;

const KINDS = { ambient: 0, distant: 1, point: 2, spot: 3 } as const;

/** Needs the `Scene` struct of `scene.ts` and `unit` of `drawFaces.ts`. */
export const LIT = /* wgsl */ `
fn toLinear(c: vec3f) -> vec3f {
  return select(pow((max(c, vec3f(0)) + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045));
}
fn toSrgb(c: vec3f) -> vec3f {
  return select(1.055 * pow(c, vec3f(1 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308));
}
/** GGX with Smith's shadowing, times pi as the matte part is. Nothing where rough is 1 and metallic 0. */
fn highlight(colour: vec3f, normal: vec3f, towards: vec3f, eye: vec3f, surface: vec2f) -> vec3f {
  let gloss = 1 - surface.x;
  let edge = max(gloss, surface.y);
  if (edge == 0) { return vec3f(0); }
  let across = unit(towards + eye);
  let nl = max(0.0, dot(normal, towards));
  let nv = max(1e-3, abs(dot(normal, eye)));
  let nh = clamp(dot(normal, across), 0, 1);
  // Never a perfect mirror, whose highlight would be smaller than a sample.
  let a = pow(max(0.045, surface.x), 2);
  let a2 = a * a;
  let spread = nh * nh * (a2 - 1) + 1;
  let hidden = nl * sqrt(nv * nv * (1 - a2) + a2) + nv * sqrt(nl * nl * (1 - a2) + a2);
  let head = mix(vec3f(0.04 * gloss), colour, surface.y);
  let fresnel = head + max(vec3f(0), vec3f(edge) - head) * pow(1 - clamp(dot(eye, across), 0, 1), 5);
  return fresnel * (a2 / (spread * spread) * 0.5 * nl / max(hidden, 1e-6));
}
/** A face of colour \`base\` at a place in view space, under the scene's lights. \`surface\` is rough, metallic. */
fn lit(base: vec3f, normal: vec3f, at: vec3f, surface: vec2f, glow: vec3f) -> vec3f {
  let colour = toLinear(base);
  let eye = select(vec3f(0, 0, 1), unit(-at), scene.perspective == 1);
  var sum = vec3f(0);
  var shine = vec3f(0);
  for (var i = 0u; i < scene.lampCount; i++) {
    let lamp = scene.lamps[i];
    let kind = u32(lamp.at.w);
    if (kind == ${KINDS.ambient}) { sum += lamp.colour.rgb; shine += lamp.colour.rgb * colour * surface.y; continue; }
    var towards = lamp.at.xyz;
    if (kind != ${KINDS.distant}) {
      towards = unit(lamp.at.xyz - at);
      if (kind == ${KINDS.spot} && dot(-towards, lamp.aim.xyz) < lamp.colour.w) { continue; }
    }
    sum += lamp.colour.rgb * max(0.0, dot(normal, towards));
    shine += lamp.colour.rgb * highlight(colour, normal, towards, eye, surface);
  }
  return round(toSrgb(clamp(colour * sum * (1 - surface.y) + shine + toLinear(glow), vec3f(0), vec3f(1))) * 255) / 255;
}
`;

const linear = (c: number): number => (c <= 0.04045 ? Math.max(0, c) / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** The lights in view space, `LIGHT_FLOATS` numbers each. */
export function packLights(lights: readonly Light[], view: ArrayLike<number>): Float32Array {
  if (lights.length > MAX_LIGHTS) throw new Error(`A scene can have at most ${MAX_LIGHTS} lights; this one has ${lights.length}.`);
  const turned = ([x, y, z]: Light['direction']): number[] => {
    const moved = [0, 1, 2].map((row) => view[row]! * x + view[4 + row]! * y + view[8 + row]! * z);
    const length = Math.hypot(...moved);
    return moved.map((part) => (length > 0 ? part / length : 0));
  };
  const out = new Float32Array(lights.length * LIGHT_FLOATS);
  lights.forEach(({ type, translate, direction, color, intensity, exposure = 0, coneangle = LIGHT_DEFAULTS.coneangle }, i) => {
    const aim = turned(direction);
    const at =
      type === 'distant'
        ? aim.map((part) => -part)
        : [0, 1, 2].map((row) => view[row]! * translate[0] + view[4 + row]! * translate[1] + view[8 + row]! * translate[2] + view[12 + row]!);
    // Bounded, so that no light is so bright that black turns into no number.
    const power = Math.min(1e30, Math.max(0, intensity * 2 ** exposure));
    const colour = [0, 1, 2].map((c) => linear(color[c]!) * power);
    out.set([...at, KINDS[type], ...colour, Math.cos((coneangle * Math.PI) / 360), ...aim, 0], i * LIGHT_FLOATS);
  });
  return out;
}
