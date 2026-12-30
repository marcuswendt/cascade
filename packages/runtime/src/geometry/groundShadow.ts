import type { Camera, Color, Geometry, Light, Scene } from "@cascade/contracts";

import { cameraBasis, frameAspect } from "../camera/index.js";
import { positionReader } from "./faces.js";
import type { DrawingSurface } from "./render.js";
import { surfaceFaces } from "./shade.js";
import { unpack } from "./unpack.js";

/**
 * The shadow a scene's shaded faces throw on a level floor at their lowest
 * point. The faces are flattened onto the floor along many slightly different
 * light directions, and the average is how dark each place is. All of it on the
 * processor, so a picture has the same shadow drawn on a card or in software.
 */

/** Cells along each side of the shadow map. */
const CELLS = 512;
/** Enough that the edge of any one does not show as a step; fewer above `MANY_FACES`, to save time. */
const DIRECTIONS = 128;
const FEWEST_DIRECTIONS = 32;
const MANY_FACES = 100_000;
/** How far the light directions spread at full softness, as sideways travel per unit of height. */
const SPREAD = 0.8;
/** The most a shadow leans, so that a light near the horizon does not throw it out of reach. */
const MAX_LEAN = 4;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

export interface GroundShadow {
  readonly ground: number;
  /** How much of the light is blocked at a place on the floor, 0..1. */
  at(x: number, z: number): number;
}

interface Caster {
  /** x, y, z of each point. */
  readonly points: Float64Array;
  readonly vertexPoints: Int32Array;
  readonly offsets: Int32Array;
  readonly faces: Int32Array;
}

function casterOf(source: Geometry): Caster | undefined {
  const geometry = unpack(source);
  if ((geometry.point.P?.size ?? 0) < 3) return undefined;
  const shaded = surfaceFaces(geometry);
  if (!shaded) return undefined;
  const position = positionReader(geometry);
  const points = new Float64Array(geometry.pointCount * 3);
  for (let index = 0; index < points.length; index += 1) points[index] = position(Math.floor(index / 3), index % 3);
  const faces = new Int32Array(shaded.reduce((sum, one) => sum + one, 0));
  let count = 0;
  shaded.forEach((one, primitive) => { if (one) faces[count++] = primitive; });
  const { vertexPoints, offsets } = geometry.topology;
  return { points, vertexPoints, offsets, faces };
}

/** Sideways travel (x, z) per unit of height, for each light direction. */
function leans(lights: readonly Light[], softness: number, faces: number): [number, number][] {
  const sun = lights.find((light) => light.type === "distant" && light.direction[1] < 0);
  let x = sun ? sun.direction[0] / -sun.direction[1] : 0;
  let z = sun ? sun.direction[2] / -sun.direction[1] : 0;
  const lean = Math.hypot(x, z);
  if (lean > MAX_LEAN) {
    x *= MAX_LEAN / lean;
    z *= MAX_LEAN / lean;
  }
  if (softness <= 0) return [[x, z]];
  const count = Math.max(FEWEST_DIRECTIONS, Math.round(DIRECTIONS * Math.min(1, MANY_FACES / faces)));
  return Array.from({ length: count }, (_, index) => {
    const radius = SPREAD * softness * Math.sqrt((index + 0.5) / count);
    return [x + radius * Math.cos(index * GOLDEN_ANGLE), z + radius * Math.sin(index * GOLDEN_ANGLE)];
  });
}

/** Whether the camera sees the floor's upper side. */
function seesFloor(camera: Camera, ground: number): boolean {
  return camera.projection === "orthographic" ? cameraBasis(camera).forward[1] < 0 : camera.translate[1] > ground;
}

/** Undefined when there is nothing to draw: no shaded faces, or a camera below the floor. */
export function groundShadow(scene: Scene, camera: Camera, softness: number): GroundShadow | undefined {
  const casters = scene.geometry.map(casterOf).filter((one) => one !== undefined);
  const corners = (visit: (x: number, y: number, z: number) => void) => {
    for (const { points, vertexPoints, offsets, faces } of casters)
      for (const face of faces)
        for (let vertex = offsets[face]!; vertex < offsets[face + 1]!; vertex += 1) {
          const at = vertexPoints[vertex]! * 3;
          visit(points[at]!, points[at + 1]!, points[at + 2]!);
        }
  };
  let ground = Infinity;
  corners((_, y) => { if (y < ground) ground = y; });
  if (!Number.isFinite(ground) || !seesFloor(camera, ground)) return undefined;

  const directions = leans(scene.lights, softness, casters.reduce((sum, { faces }) => sum + faces.length, 0));
  let left = Infinity;
  let right = -Infinity;
  let back = Infinity;
  let front = -Infinity;
  corners((px, y, pz) => {
    for (const [leanX, leanZ] of directions) {
      const x = px + leanX * (y - ground);
      const z = pz + leanZ * (y - ground);
      if (x < left) left = x;
      if (x > right) right = x;
      if (z < back) back = z;
      if (z > front) front = z;
    }
  });
  // Two empty cells all round, so that the edge fades to nothing.
  const cell = Math.max(right - left, front - back) / (CELLS - 4);
  if (!(cell > 0 && cell < Infinity)) return undefined;
  const map = castFaces(casters, directions, ground, [left - 2 * cell, back - 2 * cell], cell);

  const read = (column: number, row: number) =>
    column < 0 || row < 0 || column >= CELLS || row >= CELLS ? 0 : map[row * CELLS + column]!;
  return {
    ground,
    at(x, z) {
      const across = (x - left) / cell + 1.5;
      const down = (z - back) / cell + 1.5;
      const column = Math.floor(across);
      const row = Math.floor(down);
      if (!(column >= -1 && row >= -1 && column < CELLS && row < CELLS)) return 0;
      const u = across - column;
      const v = down - row;
      return (
        ((read(column, row) * (1 - u) + read(column + 1, row) * u) * (1 - v) +
          (read(column, row + 1) * (1 - u) + read(column + 1, row + 1) * u) * v) / directions.length
      );
    },
  };
}

/** For each cell, how many of the directions some face covers it from. */
function castFaces(
  casters: readonly Caster[],
  directions: readonly (readonly [number, number])[],
  ground: number,
  origin: readonly [number, number],
  cell: number,
): Uint8Array {
  const map = new Uint8Array(CELLS * CELLS);
  /** The last direction that covered a cell, counted from 1: many faces cover it once. */
  const last = new Uint8Array(CELLS * CELLS);
  const crossings: number[] = [];
  directions.forEach(([leanX, leanZ], direction) => {
    for (const { points, vertexPoints, offsets, faces } of casters) {
      const flat = new Float64Array((points.length / 3) * 2);
      for (let from = 0, to = 0; from < points.length; from += 3, to += 2) {
        const height = points[from + 1]! - ground;
        flat[to] = (points[from]! + leanX * height - origin[0]) / cell;
        flat[to + 1] = (points[from + 2]! + leanZ * height - origin[1]) / cell;
      }
      for (const face of faces) {
        const start = offsets[face]!;
        const end = offsets[face + 1]!;
        let top = Infinity;
        let bottom = -Infinity;
        for (let vertex = start; vertex < end; vertex += 1) {
          const y = flat[vertexPoints[vertex]! * 2 + 1]!;
          if (y < top) top = y;
          if (y > bottom) bottom = y;
        }
        // Even-odd between the crossings of each row, as in `shade.ts`.
        for (let row = Math.max(0, Math.ceil(top - 0.5)); row + 0.5 < bottom && row < CELLS; row += 1) {
          const y = row + 0.5;
          crossings.length = 0;
          for (let vertex = start; vertex < end; vertex += 1) {
            let a = vertexPoints[vertex]! * 2;
            let b = vertexPoints[vertex + 1 === end ? start : vertex + 1]! * 2;
            if (flat[a + 1]! > flat[b + 1]!) [a, b] = [b, a];
            const ay = flat[a + 1]!;
            const by = flat[b + 1]!;
            if (y < ay || y >= by) continue;
            crossings.push(flat[a]! + ((flat[b]! - flat[a]!) * (y - ay)) / (by - ay));
          }
          if (crossings.length > 2) crossings.sort((a, b) => a - b);
          for (let pair = 0; pair + 1 < crossings.length; pair += 2) {
            const from = Math.min(crossings[pair]!, crossings[pair + 1]!);
            const to = Math.max(crossings[pair]!, crossings[pair + 1]!);
            const stop = Math.min(CELLS, Math.ceil(to - 0.5));
            for (let column = Math.max(0, Math.ceil(from - 0.5)); column < stop; column += 1) {
              const at = row * CELLS + column;
              if (last[at] === direction + 1) continue;
              last[at] = direction + 1;
              map[at]! += 1;
            }
          }
        }
      }
    }
  });
  return map;
}

/**
 * Puts the background and then the shadow behind a picture drawn on nothing.
 * Every shaded face is above the floor and so is the camera, so the picture is
 * always in front.
 */
export function layShadow(
  surface: DrawingSurface,
  camera: Camera,
  shadow: GroundShadow,
  { amount, background }: { readonly amount: number; readonly background: Color },
): void {
  const context = surface.getContext("2d")!;
  const { width, height } = surface;
  const image = context.getImageData(0, 0, width, height);
  const { data } = image;
  const { eye, forward, right, up } = cameraBasis(camera);
  const flat = camera.projection === "orthographic";
  const halfWidth = flat ? camera.orthowidth / 2 : camera.aperture / (2 * camera.focal);
  const halfHeight = halfWidth / (frameAspect(camera) || 1);
  const [red, green, blue, cover] = background as unknown as readonly [number, number, number, number];

  for (let row = 0; row < height; row += 1) {
    const y = (1 - (2 * (row + 0.5)) / height) * halfHeight;
    for (let column = 0; column < width; column += 1) {
      const at = (row * width + column) * 4;
      const alpha = data[at + 3]! / 255;
      if (alpha === 1) continue;
      const x = ((2 * (column + 0.5)) / width - 1) * halfWidth;
      const aside = (axis: 0 | 1 | 2) => right[axis] * x + up[axis] * y;
      const fall = forward[1] + (flat ? 0 : aside(1));
      let dark = 0;
      if (fall < 0) {
        const far = (shadow.ground - eye[1] - (flat ? aside(1) : 0)) / fall;
        const reach = flat ? 1 : far;
        dark = amount * shadow.at(
          eye[0] + forward[0] * far + aside(0) * reach,
          eye[2] + forward[2] * far + aside(2) * reach,
        );
      }
      // Straight alpha: the picture over black over the background.
      const base = cover * (1 - dark) * (1 - alpha);
      const total = alpha + dark * (1 - alpha) + base;
      if (total === 0) continue;
      data[at] = (data[at]! * alpha + red * 255 * base) / total;
      data[at + 1] = (data[at + 1]! * alpha + green * 255 * base) / total;
      data[at + 2] = (data[at + 2]! * alpha + blue * 255 * base) / total;
      data[at + 3] = total * 255;
    }
  }
  context.putImageData(image, 0, 0);
}
