import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import type { SolidKernel, SolidMesh } from '../../../packages/runtime/src/geometry/solidKernel.js';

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
      throw new Error(`geometry/solid-kernel: the solid kernel could not start: ${text(error)}`);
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
      throw new Error(`geometry/solid-kernel: the solid kernel failed: ${text(error)}${crashed ? ' It most likely ran out of memory; try fewer faces or a coarser volume.' : ''}`);
    } finally {
      if (!crashed) for (const solid of owned) solid.delete();
    }
  }

  return {
    combine: (operation, a, b) => use((manifold, own): SolidMesh => {
      const { Manifold, Mesh64 } = manifold;
      const id = Manifold.reserveIDs(1);
      const solid = ({ vertices, triangles, faces }: SolidMesh): Manifold => own(new Manifold(new Mesh64({
        numProp: 3,
        vertProperties: vertices,
        triVerts: triangles,
        runIndex: Uint32Array.of(0, triangles.length),
        runOriginalID: Uint32Array.of(id),
        faceID: faces,
      })));
      const read = (from: Manifold): SolidMesh => {
        const status = from.status();
        if (status !== 'NoError') throw new Error(status);
        const { vertProperties, triVerts, faceID } = from.getMesh64();
        return { vertices: vertProperties, triangles: triVerts, faces: faceID };
      };
      const joined = (set: readonly Manifold[]): Manifold => (set.length === 1 ? set[0]! : own(Manifold.union(set)));
      const setA = a.map(solid);
      const setB = b.map(solid);
      const result = read(operation === 'union'
        ? joined([...setA, ...setB])
        : operation === 'intersect'
          ? own(Manifold.intersection([joined(setA), joined(setB)]))
          : setB.length ? own(Manifold.difference([joined(setA), ...setB])) : joined(setA));
      // Manifold merges faces only within one mesh, so faces shared between meshes need the result read back as one.
      return result.triangles.length && sharesFaces([...a, ...b]) ? read(own(solid(result).simplify())) : result;
    }),

    triangulate: (polygons) => use((manifold) =>
      polygons.map((polygon) => manifold.triangulate([polygon.map(([x, y]) => [x, y] as [number, number])]))),

    levelSet: (value, min, max) => use(({ Manifold }, own) => {
      const solid = own(Manifold.levelSet(([x, y, z]) => value(x, y, z), { min: [...min], max: [...max] }, 1));
      const status = solid.status();
      if (status !== 'NoError') throw new Error(status);
      const { vertProperties, triVerts } = solid.getMesh64();
      return { vertices: vertProperties, triangles: triVerts };
    }),
  };
}

/** Whether any face number appears in more than one mesh. */
function sharesFaces(meshes: readonly SolidMesh[]): boolean {
  const owner = new Map<number, SolidMesh>();
  return meshes.some((mesh) => mesh.faces.some((face) => {
    const first = owner.get(face);
    if (!first) owner.set(face, mesh);
    return first !== undefined && first !== mesh;
  }));
}

const text = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** One kernel per host process or page. */
export const solidKernel: SolidKernel = createManifoldKernel();
