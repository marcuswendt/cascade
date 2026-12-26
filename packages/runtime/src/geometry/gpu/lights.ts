/**
 * The scene's lights as the card reads them, and the shading they give. With no
 * light the faces keep their one light fixed to the camera (`drawFaces.ts`).
 *
 * Houdini's `/obj/hlight` with No Attenuation: a light is as strong at any
 * distance, and `intensity` doubles with each stop of `exposure`. Faces are
 * Lambert, lit in linear light, so one distant light of intensity 1 straight at a
 * face shows its own colour. A spot has a hard edge at half its cone angle.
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
/** A face of colour \`base\` at a place in view space, under the scene's lights. */
fn lit(base: vec3f, normal: vec3f, at: vec3f) -> vec3f {
  var sum = vec3f(0);
  for (var i = 0u; i < scene.lampCount; i++) {
    let lamp = scene.lamps[i];
    let kind = u32(lamp.at.w);
    if (kind == ${KINDS.ambient}) { sum += lamp.colour.rgb; continue; }
    var towards = lamp.at.xyz;
    if (kind != ${KINDS.distant}) {
      towards = unit(lamp.at.xyz - at);
      if (kind == ${KINDS.spot} && dot(-towards, lamp.aim.xyz) < lamp.colour.w) { continue; }
    }
    sum += lamp.colour.rgb * max(0.0, dot(normal, towards));
  }
  return round(toSrgb(clamp(toLinear(base) * sum, vec3f(0), vec3f(1))) * 255) / 255;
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
