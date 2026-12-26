/** Scenes of packed copies for the tests of Studio's graphics-card view. */
import { createGeometry, type Geometry } from '@cascade/contracts';
import { copies, cube, random, sphere, strokes, type V } from './viewport-gpu-shapes';

const next = random(11);
const about = (reach: number, middle: V = [0, 0, 0]): V => [middle[0] + (next() - 0.5) * reach, middle[1] + (next() - 0.5) * reach, middle[2] + (next() - 0.5) * reach];

/** Turned about a slanted axis, then scaled along the shape's own x, y and z. */
function turned(angle: number, x: number, y = x, z = x): number[] {
  const [a, b, c] = [0.48, 0.6, 0.64];
  const [sin, cos] = [Math.sin(angle), Math.cos(angle)];
  const k = 1 - cos;
  return [
    a * a * k + cos, a * b * k + c * sin, a * c * k - b * sin,
    a * b * k - c * sin, b * b * k + cos, b * c * k + a * sin,
    a * c * k + b * sin, b * c * k - a * sin, c * c * k + cos,
  ].map((value, i) => value * [x, y, z][Math.floor(i / 3)]!);
}
const many = <T>(count: number, make: (i: number) => T): T[] => Array.from({ length: count }, (_, i) => make(i));
const tint = (alpha = 1): number[] => [next(), next(), next() * 2, alpha];
const flatten = (geometry: Geometry): Geometry => createGeometry({
  ...geometry,
  point: { P: { storage: 'f64', size: 2, data: (geometry.point.P!.data as Float64Array).filter((_, i) => i % 3 < 2) } },
} as never);

const ball = sphere(24, 16, true);
const far: V = [250_000, -80_000, 400_000];
const farShape: V = [3000, 200, -5000];
const painted = cube([0, 0, 0], 1, [[0.9, 0.2, 0.2, 1], [1.8, 1.2, 0.4, 1], [0.2, 0.9, 0.2, 1], [0.2, 0.3, 0.9, 0.5], [0.5, 0.1, 0.6, 1], [0.3, 2.5, 1.1, 1]]);

/** Compared as faces are. */
export const copyScenes: { name: string; geometry: Geometry[]; view: { distance: number; ortho?: boolean; pivot?: V } }[] = [
  { name: 'plain copies', geometry: [copies([ball], many(60, (i) => ({ at: about(3), turn: turned(i, 0.3) })))], view: { distance: 8 } },
  { name: 'mirrored', geometry: [copies([ball, cube()], many(40, (i) => ({ at: about(3), shape: i % 2, turn: turned(i, -0.3, 0.3, 0.3) })))], view: { distance: 8 } },
  { name: 'uneven scale', geometry: [copies([ball], [...many(40, (i) => ({ at: about(3), turn: turned(i, 0.05 + next() * 0.7, 0.3, 0.05) })), { at: [0, 0, 0], turn: [0.5, 0.4, 0, 0, 0.5, 0.6, 0.2, 0, 0.5] }, { at: [1, 1, 1], turn: [0.8, 0, 0, 0, 0.8, 0, 0, 0, 0] }])], view: { distance: 8 } },
  { name: 'own colours', geometry: [copies([ball], many(60, (i) => ({ at: about(3), turn: turned(i, 0.3), colour: tint(i % 5 ? 1 : 0.5) })))], view: { distance: 8 } },
  { name: 'colours of the shape', geometry: [copies([painted], many(40, (i) => ({ at: about(3), turn: turned(i, 0.25), colour: tint() })))], view: { distance: 8 } },
  // The second shape has no colour and neither have the copies: it is given nothing at all, as unpacking gives it.
  { name: 'two shapes', geometry: [copies([painted, ball, cube([0.4, 0, 0], 0.7)], many(45, (i) => ({ at: about(3), shape: (i * 7) % 3, turn: turned(i, 0.25), colour: tint() })))], view: { distance: 8 } },
  { name: 'colourless beside coloured', geometry: [copies([painted, ball], many(20, (i) => ({ at: about(3), shape: i % 2, turn: turned(i, 0.4) })))], view: { distance: 8 } },
  { name: 'orthographic', geometry: [copies([ball, cube()], many(50, (i) => ({ at: about(3), shape: i % 2, turn: turned(i, 0.3), colour: tint() })))], view: { distance: 8, ortho: true } },
  { name: 'far from the origin', geometry: [copies([ball, cube(farShape)], many(50, (i) => (i % 2
    ? { at: about(3, [far[0] - farShape[0] / 4, far[1] - farShape[1] / 4, far[2] - farShape[2] / 4]), shape: 1, turn: [0.25, 0, 0, 0, 0.25, 0, 0, 0, 0.25] }
    : { at: about(3, far), turn: turned(i, 0.3) })))], view: { distance: 8, pivot: far } },
  { name: 'beside ordinary geometry', geometry: [sphere(60, 60), copies([cube()], many(50, (i) => ({ at: about(3), turn: turned(i, 0.2), colour: tint() })))], view: { distance: 8 } },
  { name: 'flat shape among solid', geometry: [copies([flatten(sphere(12, 8)), ball], many(30, (i) => ({ at: about(3), shape: i % 2, turn: turned(i, 0.4), colour: tint() })))], view: { distance: 8 } },
];

const amber = [0.9, 0.7, 0.3, 1];
const wave: V[] = many(9, (i) => [i / 4 - 1, Math.sin(i) * 0.4, Math.cos(i) * 0.4]);
const bare = (points: readonly V[]): Geometry => {
  const { primitive: _, ...geometry } = strokes([{ points }]);
  return createGeometry({ ...geometry, primitive: {} } as never);
};

/** Compared as lines are. `fine` is as in the child. */
export const copyLineScenes: { name: string; geometry: Geometry[]; view: { distance: number; ortho?: boolean }; fine?: number }[] = [
  { name: 'copies of thin lines', geometry: [copies([bare(wave)], many(40, (i) => ({ at: about(3), turn: turned(i, 0.6), colour: tint() })))], view: { distance: 8 } },
  { name: 'widths of the copies', fine: 4, geometry: [copies([bare(wave)], many(24, (i) => ({ at: about(3), turn: turned(i, 0.6), colour: amber, width: 1.5 + (i % 5) * 2 })))], view: { distance: 8 } },
  // One shape sets widths and leaves one out, one has none, and so have some copies: each takes the last in force.
  { name: 'widths handed on', fine: 4, geometry: [copies(
    [strokes([{ points: wave, width: 0, colour: amber }, { points: wave.map(([x, y, z]): V => [x, y + 0.5, z]), width: 7, colour: amber }]), bare(wave)],
    many(24, (i) => ({ at: about(3), shape: i % 2, turn: turned(i, 0.6), colour: amber, width: i % 3 ? 0 : 2 + (i % 4) })),
    [{ points: [[-1.5, 1.5, 0], [1.5, 1.5, 0]], width: 0, colour: amber }],
  )], view: { distance: 8 } },
  { name: 'dots in copies', fine: 4, geometry: [copies([strokes([], many(12, () => about(1)))], many(24, (i) => ({ at: about(3), turn: turned(i, 0.8) })))], view: { distance: 8 } },
  { name: 'lines about copies', geometry: [copies([ball, bare(wave)], many(40, (i) => ({ at: about(3), shape: i % 2, turn: turned(i, 0.4), colour: amber })), [{ points: [[-2, 0, 0], [2, 0.3, 0]], colour: [1, 1, 1, 1] }])], view: { distance: 8 } },
  { name: 'flat copies', geometry: [copies([flatten(bare(wave)), flatten(sphere(8, 5))], many(24, (i) => ({ at: about(3), shape: i % 2, turn: turned(i, 0.4), colour: amber })), [], 2)], view: { distance: 8, ortho: true } },
];
