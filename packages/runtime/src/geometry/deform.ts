import type { Geometry } from "@cascade/contracts";

import { geometryError } from "./attributes.js";
import { positionReader } from "./faces.js";
import { along, dot, movePoints } from "./rebuild.js";
import { cross, unit } from "./vectors.js";

/** The stretch of an axis that a deformer works along. */
export interface DeformRegion {
  /** Take the region from the points: all of them along `direction`, through their middle. */
  readonly fit?: boolean;
  /** Where the region starts, unless it is fitted. */
  readonly origin?: readonly number[];
  readonly direction?: readonly number[];
  readonly length?: number;
  /** Square to `direction` once straightened: the way a bend goes, or a side to taper. */
  readonly up?: readonly number[];
  /** Past the end, carry on as at the end; off, keep deforming. */
  readonly limit?: boolean;
  /** Deform the other side of the start as well. */
  readonly both?: boolean;
  /** A point mask: the others stay. */
  readonly group?: Uint8Array;
}

/**
 * Where a point is, measured from the region's start: `height` along the
 * direction, `rise` along up and `side` across both. `at` is the height the
 * deformation has reached, which stops at the ends of the region.
 */
interface Place {
  readonly height: number;
  readonly at: number;
  readonly rise: number;
  readonly side: number;
}

/** Move every point by `move`, which answers in height, rise and side. */
function deform(geometry: Geometry, options: DeformRegion, move: (place: Place, length: number) => readonly [number, number, number]): Geometry {
  const { fit = true, limit = true, both = false, group } = options;
  const axis = unit(options.direction ?? [0, 1, 0]);
  if (!axis) geometryError("deform-direction", "Direction must have a length above zero");
  // Without a side of its own, any up will do: the world axis furthest from the direction.
  const flattest = axis.map(Math.abs).indexOf(Math.min(...axis.map(Math.abs)));
  const wanted = options.up ?? [0, 1, 2].map((part) => (part === flattest ? 1 : 0));
  const up = unit(along(wanted, axis, -dot(wanted, axis)));
  if (!up || Math.abs(dot(up, axis)) > 1e-6) geometryError("deform-up", "Up must point away from Direction, not along it");
  const across = cross(axis, up);
  const read = positionReader(geometry);
  const place = (point: number): number[] => [read(point, 0), read(point, 1), read(point, 2)];

  let origin = options.origin ?? [0, 0, 0];
  let length = options.length ?? 1;
  if (fit) {
    const low = [Infinity, Infinity, Infinity];
    const high = [-Infinity, -Infinity, -Infinity];
    for (let point = 0; point < geometry.pointCount; point += 1) {
      if (group && !group[point]) continue;
      const position = place(point);
      [axis, up, across].forEach((way, part) => {
        const value = dot(position, way);
        low[part] = Math.min(low[part]!, value);
        high[part] = Math.max(high[part]!, value);
      });
    }
    length = high[0]! - low[0]!;
    // Nothing selected, or everything at one height: there is no stretch to deform.
    if (!(length > 0)) return movePoints(geometry, place);
    origin = [up, across].reduce((sum, way, part) => along(sum, way, (low[part + 1]! + high[part + 1]!) / 2), axis.map((value) => value * low[0]!));
  }
  if (!(length > 0) || !Number.isFinite(length)) geometryError("deform-length", `Length must be above zero; got ${length}`);
  const least = both ? (limit ? -length : -Infinity) : 0;
  const most = limit ? length : Infinity;

  return movePoints(geometry, (point) => {
    const position = place(point);
    if (group && !group[point]) return position;
    const from = along(position, origin, -1);
    const height = dot(from, axis);
    const at = Math.min(most, Math.max(least, height));
    // Exactly where it was, not within a rounding error of it.
    if (at === 0) return position;
    const [h, r, s] = move({ height, at, rise: dot(from, up), side: dot(from, across) }, length);
    return along(along(along(origin, axis, h), up, r), across, s);
  });
}

export interface BendOptions extends DeformRegion {
  /** Degrees between the region's start and its end; below zero bends away from `up`. */
  readonly angle?: number;
}

/**
 * Bend geometry towards `up` along an arc. The line through the region's start
 * keeps its length; what lies past the end goes on straight.
 */
export function bendGeometry(geometry: Geometry, options: BendOptions = {}): Geometry {
  const total = radians(options.angle ?? 90, "bend-angle");
  return deform(geometry, options, ({ height, at, rise, side }, length) => {
    const turn = (total * at) / length;
    const [sin, cos] = [Math.sin(turn), Math.cos(turn)];
    // The arc's end, as shares of its length: straight ahead when nothing turns.
    const ahead = turn === 0 ? 1 : sin / turn;
    const aside = turn === 0 ? 0 : (2 * Math.sin(turn / 2) ** 2) / turn;
    const past = height - at;
    return [at * ahead + past * cos - rise * sin, at * aside + past * sin + rise * cos, side];
  });
}

export interface TwistOptions extends DeformRegion {
  /** Degrees the region's end turns against its start, counterclockwise seen from the end. */
  readonly angle?: number;
}

/** Turn geometry about the region's axis, more the further along it is. */
export function twistGeometry(geometry: Geometry, options: TwistOptions = {}): Geometry {
  const total = radians(options.angle ?? 90, "twist-angle");
  return deform(geometry, options, ({ height, at, rise, side }, length) => {
    const turn = (total * at) / length;
    const [sin, cos] = [Math.sin(turn), Math.cos(turn)];
    return [height, rise * cos - side * sin, rise * sin + side * cos];
  });
}

export interface TaperOptions extends DeformRegion {
  /** Size at the region's end against its start; 0 is a tip. */
  readonly scale?: number;
  /** Ease in and out of the change instead of a straight slope. */
  readonly smooth?: boolean;
  /** Which way across the axis the size changes. */
  readonly across?: "both" | "up" | "side";
}

/** Scale geometry towards or away from the region's axis, more the further along it is. */
export function taperGeometry(geometry: Geometry, options: TaperOptions = {}): Geometry {
  const { scale = 0.5, smooth = false, across = "both" } = options;
  if (!Number.isFinite(scale) || scale < 0) geometryError("taper-scale", `Scale must be zero or more; got ${scale}`);
  return deform(geometry, options, ({ height, at, rise, side }, length) => {
    const share = Math.abs(at) / length;
    const eased = Math.min(1, share);
    // A slope that runs on past the end stops at the tip, rather than turning inside out.
    const size = Math.max(0, 1 + (scale - 1) * (smooth ? eased * eased * (3 - 2 * eased) : share));
    return [height, across === "side" ? rise : rise * size, across === "up" ? side : side * size];
  });
}

function radians(degrees: number, code: string): number {
  if (!Number.isFinite(degrees)) geometryError(code, "Angle must be finite");
  return (degrees * Math.PI) / 180;
}
