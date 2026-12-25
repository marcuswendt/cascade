import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import type { SolidInput, SolidKernel, SolidResult } from '../../../packages/runtime/src/geometry/solidKernel.js';

/**
 * The solid kernel for every host: Manifold in WebAssembly, and the only file
 * that touches it. The module and its wasm load on the first call, never at
 * boot. Its objects live outside the garbage collector, so each call deletes
 * every one it made, whether it returns or throws.
 */
type Load = () => Promise<ManifoldToplevel>;

async function loadManifold(): Promise<ManifoldToplevel> {
  const { default: start } = await import('manifold-3d');
  const manifold = await start();
  manifold.setup();
  return manifold;
}

export function createManifoldKernel(load: Load = loadManifold): SolidKernel {
  let loading: Promise<ManifoldToplevel> | undefined;

  async function use<T>(work: (manifold: ManifoldToplevel, own: (solid: Manifold) => Manifold) => T): Promise<T> {
    let manifold: ManifoldToplevel;
    try {
      manifold = await (loading ??= load());
    } catch (error) {
      loading = undefined; // The next call may try again.
      throw new Error(`geometry/solid-kernel: the solid kernel could not start: ${text(error)}`, { cause: error });
    }
    const owned = new Set<Manifold>();
    let crashed = false;
    try {
      return work(manifold, (solid) => {
        owned.add(solid);
        return solid;
      });
    } catch (error) {
      // A trap (out of memory, mostly) leaves the instance unusable: start a fresh one next time.
      crashed = error instanceof WebAssembly.RuntimeError;
      if (crashed) loading = undefined;
      throw new Error(`geometry/solid-kernel: the solid kernel failed: ${text(error)}`, { cause: error });
    } finally {
      if (!crashed) for (const solid of owned) solid.delete();
    }
  }

  return {
    combine: (operation, a, b) => use((manifold, own): SolidResult => {
      const { Manifold, Mesh64 } = manifold;
      const origins = [...new Set([...a, ...b].map(({ origin }) => origin))];
      const firstId = Manifold.reserveIDs(origins.length);
      const solid = (input: SolidInput): Manifold => own(new Manifold(new Mesh64({
        numProp: input.stride,
        vertProperties: input.vertices,
        triVerts: input.triangles,
        runIndex: Uint32Array.of(0, input.triangles.length),
        runOriginalID: Uint32Array.of(firstId + origins.indexOf(input.origin)),
        faceID: input.faces,
      })));
      const joined = (set: readonly Manifold[]): Manifold => (set.length === 1 ? set[0]! : own(Manifold.union(set)));
      const setA = a.map(solid);
      const setB = b.map(solid);
      const result = operation === 'union'
        ? joined([...setA, ...setB])
        : operation === 'intersect'
          ? own(Manifold.intersection([joined(setA), joined(setB)]))
          : setB.length ? own(Manifold.difference([joined(setA), ...setB])) : joined(setA);
      const status = result.status();
      if (status !== 'NoError') throw new Error(status);
      const mesh = result.getMesh64();
      return {
        stride: mesh.numProp,
        vertices: mesh.vertProperties,
        triangles: mesh.triVerts,
        faces: mesh.faceID,
        runs: Array.from(mesh.runOriginalID, (id, run) => ({
          origin: origins[id - firstId]!,
          start: mesh.runIndex[run]! / 3,
          end: mesh.runIndex[run + 1]! / 3,
        })),
        mergeFrom: mesh.mergeFromVert,
        mergeTo: mesh.mergeToVert,
      };
    }),

    triangulate: (polygons) => use((manifold) =>
      polygons.map((polygon) => manifold.triangulate([polygon.map(([x, y]) => [x, y] as [number, number])]))),
  };
}

const text = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** One kernel per host process or page. */
export const solidKernel: SolidKernel = createManifoldKernel();
