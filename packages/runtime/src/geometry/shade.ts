import type { Color, Geometry } from "@cascade/contracts";

import { projectionMatrix, viewMatrix } from "../camera/index.js";
import { numericAttribute, readElement } from "./attributes.js";
import { isFace, positionReader } from "./faces.js";
import type { Occluder, SolidShader } from "./render.js";

/**
 * Solid faces for `renderScene`: a small software rasteriser with a depth
 * buffer. Apart from `render.ts` so a host can load it only when it draws.
 *
 * A face is shaded when its `P` is 3-wide and it shares an edge with another
 * face. Everything else is stroked as before, cut where a surface is nearer.
 * A depth buffer, because sorting faces fails on long thin triangles.
 * Shading is flat, from one light fixed to the camera.
 */

const DEFAULT_FILL: Color = [0.72, 0.72, 0.74, 1];

/** Samples per pixel along each axis, dropped to 1 above this many pixels. */
const SAMPLES = 2;
const SUPERSAMPLE_LIMIT = 4_200_000;
/** How far behind a surface, as a share of its distance, a line still shows. */
const BIAS = 0.002;
const NEAR_W = 1e-4;
const LIGHT = [0.36, 0.54, 0.76] as const;
const AMBIENT = 0.28;

/** Faces that share an edge with another face; undefined when there are none. */
function surfaceFaces(geometry: Geometry): Uint8Array | undefined {
  const position = geometry.point.P;
  if (!position || position.storage === "string" || position.size < 3) return undefined;
  const { vertexPoints, offsets } = geometry.topology;
  const first = new Map<number, number>();
  const found = new Uint8Array(geometry.primitiveCount);
  let any = false;
  for (let primitive = 0; primitive < geometry.primitiveCount; primitive += 1) {
    if (!isFace(geometry, primitive)) continue;
    const end = offsets[primitive + 1]!;
    for (let vertex = offsets[primitive]!; vertex < end; vertex += 1) {
      const a = vertexPoints[vertex]!;
      const b = vertexPoints[vertex + 1 === end ? offsets[primitive]! : vertex + 1]!;
      if (a === b) continue;
      const key = Math.min(a, b) * geometry.pointCount + Math.max(a, b);
      const other = first.get(key);
      if (other === undefined) first.set(key, primitive);
      else if (other !== primitive) {
        found[other] = 1;
        found[primitive] = 1;
        any = true;
      }
    }
  }
  return any ? found : undefined;
}

/** A corner in clip space, with its view position for the normal. */
type Corner = readonly [x: number, y: number, z: number, w: number, vx: number, vy: number, vz: number];

/** Cut a polygon to the part in front of the camera. */
function clipNear(corners: readonly Corner[]): readonly Corner[] {
  if (corners.every((corner) => corner[3] >= NEAR_W)) return corners;
  const kept: Corner[] = [];
  corners.forEach((a, index) => {
    const b = corners[(index + 1) % corners.length]!;
    if (a[3] >= NEAR_W) kept.push(a);
    if ((a[3] >= NEAR_W) !== (b[3] >= NEAR_W)) {
      const t = (NEAR_W - a[3]) / (b[3] - a[3]);
      kept.push(a.map((value, i) => value + (b[i]! - value) * t) as unknown as Corner);
    }
  });
  return kept;
}

export function solidShader(fill: Color = DEFAULT_FILL): SolidShader {
  return (context, surface, scene, options) => {
    const faces = scene.map(surfaceFaces);
    if (faces.every((one) => !one)) return undefined;

    const { camera, opacity } = options;
    const perspective = camera.projection !== "orthographic";
    const view = viewMatrix(camera);
    const projection = projectionMatrix(camera);
    const width = surface.width;
    const height = surface.height;
    const samples = width * height > SUPERSAMPLE_LIMIT ? 1 : SAMPLES;
    const columns = width * samples;
    const rows = height * samples;
    // Depth grows with distance and is linear across a flat face on screen:
    // -1/w under perspective, view distance under orthographic.
    const depth = new Float64Array(columns * rows).fill(Infinity);
    const paint = new Uint32Array(columns * rows);
    const colours: number[][] = [[0, 0, 0, 0]];
    const colourIndex = new Map<string, number>();

    const corner = (read: (point: number, axis: number) => number, point: number): Corner => {
      const x = read(point, 0);
      const y = read(point, 1);
      const z = read(point, 2);
      const at = (row: number) =>
        view[row]! * x + view[4 + row]! * y + view[8 + row]! * z + view[12 + row]!;
      const vx = at(0);
      const vy = at(1);
      const vz = at(2);
      const clip = (row: number) =>
        projection[row]! * vx + projection[4 + row]! * vy + projection[8 + row]! * vz + projection[12 + row]!;
      return [clip(0), clip(1), clip(2), clip(3), vx, vy, vz];
    };
    /** Sample coordinates and depth. */
    const screen = (c: Corner) =>
      [
        (c[0] / c[3] + 1) * 0.5 * columns,
        (1 - c[1] / c[3]) * 0.5 * rows,
        perspective ? -1 / c[3] : -c[6],
      ] as const;

    /** Even-odd scanline fill, so a concave face needs no triangles. */
    const raster = (corners: readonly (readonly [number, number, number])[], colour: number) => {
      let top = Infinity;
      let bottom = -Infinity;
      for (const [, y] of corners) {
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
      const last = Math.min(rows - 1, Math.ceil(bottom - 0.5) - 1);
      for (let row = Math.max(0, Math.ceil(top - 0.5)); row <= last; row += 1) {
        const y = row + 0.5;
        const crossings: [number, number][] = [];
        for (let index = 0; index < corners.length; index += 1) {
          let a = corners[index]!;
          let b = corners[(index + 1) % corners.length]!;
          // Always from the upper end, so both faces on an edge agree exactly.
          if (a[1] > b[1]) [a, b] = [b, a];
          if (y < a[1] || y >= b[1]) continue;
          const t = (y - a[1]) / (b[1] - a[1]);
          crossings.push([a[0] + (b[0] - a[0]) * t, a[2] + (b[2] - a[2]) * t]);
        }
        crossings.sort((a, b) => a[0] - b[0]);
        for (let pair = 0; pair + 1 < crossings.length; pair += 2) {
          const [x0, d0] = crossings[pair]!;
          const [x1, d1] = crossings[pair + 1]!;
          const end = Math.min(columns, Math.ceil(x1 - 0.5));
          for (let column = Math.max(0, Math.ceil(x0 - 0.5)); column < end; column += 1) {
            const d = d0 + ((d1 - d0) * (column + 0.5 - x0)) / (x1 - x0);
            const at = row * columns + column;
            if (d < depth[at]!) {
              depth[at] = d;
              paint[at] = colour;
            }
          }
        }
      }
    };

    scene.forEach((geometry, layer) => {
      const shaded = faces[layer];
      if (!shaded) return;
      const read = positionReader(geometry);
      const cd = numericAttribute(geometry.primitive.Cd, "primitive.Cd", [4]);
      const { vertexPoints, offsets } = geometry.topology;
      for (let primitive = 0; primitive < geometry.primitiveCount; primitive += 1) {
        if (!shaded[primitive]) continue;
        const whole: Corner[] = [];
        for (let vertex = offsets[primitive]!; vertex < offsets[primitive + 1]!; vertex += 1)
          whole.push(corner(read, vertexPoints[vertex]!));
        const corners = perspective ? clipNear(whole) : whole;
        if (corners.length < 3) continue;

        // Newell's normal in view space, turned to face the viewer.
        let nx = 0;
        let ny = 0;
        let nz = 0;
        corners.forEach((a, index) => {
          const b = corners[(index + 1) % corners.length]!;
          nx += (a[5] - b[5]) * (a[6] + b[6]);
          ny += (a[6] - b[6]) * (a[4] + b[4]);
          nz += (a[4] - b[4]) * (a[5] + b[5]);
        });
        const length = Math.hypot(nx, ny, nz);
        if (length === 0) continue;
        const from = corners[0]!;
        const facing = perspective ? nx * from[4] + ny * from[5] + nz * from[6] : -nz;
        const sign = (facing > 0 ? -1 : 1) / length;
        const lit = Math.max(0, sign * (nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]));
        const light = AMBIENT + (1 - AMBIENT) * lit;
        const base = (cd ? readElement(cd, primitive) : fill) as unknown as readonly number[];
        const rgba = [0, 1, 2].map((i) => Math.round(Math.min(1, Math.max(0, base[i]! * light)) * 255));
        rgba.push(base[3] ?? 1);
        const key = rgba.join();
        let colour = colourIndex.get(key);
        if (colour === undefined) {
          colour = colours.push(rgba) - 1;
          colourIndex.set(key, colour);
        }
        raster(corners.map(screen), colour);
      }
    });

    // Average the samples of each pixel and lay it over what is there.
    const image = context.getImageData(0, 0, width, height);
    const data = image.data;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        for (let j = 0; j < samples; j += 1) {
          for (let i = 0; i < samples; i += 1) {
            const colour = paint[(y * samples + j) * columns + x * samples + i]!;
            if (!colour) continue;
            const [cr, cg, cb, ca] = colours[colour]!;
            r += cr! * ca!;
            g += cg! * ca!;
            b += cb! * ca!;
            a += ca!;
          }
        }
        if (a <= 0) continue;
        const alpha = (a / (samples * samples)) * opacity;
        const at = (y * width + x) * 4;
        const under = (data[at + 3]! / 255) * (1 - alpha);
        const out = alpha + under;
        if (out <= 0) continue;
        data[at] = ((r / a) * alpha + data[at]! * under) / out;
        data[at + 1] = ((g / a) * alpha + data[at + 1]! * under) / out;
        data[at + 2] = ((b / a) * alpha + data[at + 2]! * under) / out;
        data[at + 3] = out * 255;
      }
    }
    context.putImageData(image, 0, 0);

    /** Is a place (in samples) behind the surface drawn there? */
    const behind = (x: number, y: number, d: number): boolean => {
      const column = Math.floor(x);
      const row = Math.floor(y);
      if (column < 0 || row < 0 || column >= columns || row >= rows) return false;
      const nearest = depth[row * columns + column]!;
      return d > nearest + Math.abs(nearest) * BIAS;
    };

    return scene.map((geometry, layer): Occluder => {
      const read = positionReader(geometry);
      const shaded = faces[layer];
      return {
        shaded: (primitive) => shaded?.[primitive] === 1,
        hidden: (point) => {
          const c = corner(read, point);
          return behind(...screen(c));
        },
        line: (path, from, to) => {
          const ends = [corner(read, from), corner(read, to)] as const;
          const a = screen(ends[0]);
          const b = screen(ends[1]);
          const at = (t: number) =>
            [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t] as const;
          // One test per output pixel, capped for a line far off the frame.
          const steps = Math.min(
            8192,
            Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / samples)),
          );
          let start: number | undefined;
          for (let step = 0; step <= steps; step += 1) {
            const seen = !behind(...at(step / steps));
            if (seen) start ??= step;
            if (start !== undefined && (!seen || step === steps)) {
              const end = seen ? step : step - 1;
              if (end > start) {
                const p = at(start / steps);
                const q = at(end / steps);
                path.moveTo(p[0] / samples, p[1] / samples);
                path.lineTo(q[0] / samples, q[1] / samples);
              }
              start = undefined;
            }
          }
        },
      };
    });
  };
}
