import type { NodeDefinition } from "@cascade/contracts";

/**
 * The nodes between solids and volumes. Apart from `definitions.ts` for the
 * same reason as `solidDefinitions.ts`: first paint.
 */

export const meshToVolumeDefinition = {
  apiVersion: 1,
  label: "Mesh to Volume",
  description: "Turn a closed solid into a volume: a grid of distances to its surface, or of density. Join overlapping parts with Boolean first, or the distances inside are measured to buried faces.",
  category: "adjust",
  tags: ["vdb from polygons", "vdb", "sdf", "distance field", "fog", "density", "voxel", "convert", "solid", "3d", "geometry"],
  icon: "Boxes",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry", description: "One or more closed solids. An open mesh is refused; Mesh Check shows where it is open." },
    divisions: { kind: "data", type: "int", default: 64, min: 1, step: 1, description: "Voxels along the longest side when Size By is Divisions. Twice as many keeps finer detail and takes about eight times the memory. VolumeToMesh may run out of memory past about 384 samples a side." },
    voxelSize: { kind: "data", type: "float", default: 0.1, min: 0, description: "Side of one voxel when Size By is Voxel Size, above zero. Smaller keeps finer detail." },
    padding: { kind: "data", type: "int", default: 3, min: 1, step: 1, description: "Empty voxels around the solid. Leave more room than VolumeToMesh's Isovalue grows it by, or the result is cut flat." },
  },
  outputs: { geometry: { kind: "data", type: "geometry", description: "One volume. The mesh and its attributes are not kept, apart from detail attributes." } },
  props: {
    sizeBy: {
      type: "string",
      default: "divisions",
      label: "Size By",
      control: "select",
      options: [{ value: "divisions", label: "Divisions" }, { value: "voxelSize", label: "Voxel Size" }],
      description: "Divisions fits the voxels to the solid. Voxel Size keeps them the same size whatever the solid does, which is steadier when it moves or grows.",
    },
    output: {
      type: "string",
      default: "distance",
      label: "Output",
      control: "select",
      options: [{ value: "distance", label: "Distance" }, { value: "density", label: "Density" }],
      description: "Distance is to the surface, negative inside: choose it to grow, shrink or round a shape. Density is 1 inside and 0 outside, like fog.",
    },
    name: { type: "string", default: "", label: "Name", description: "Name of the volume. Empty names it distance or density." },
  },
} as const satisfies NodeDefinition;

export const volumeToMeshDefinition = {
  apiVersion: 1,
  label: "Volume to Mesh",
  description: "Turn volumes into closed solids of triangles. Past about 384 samples a side it may run out of memory: use a coarser volume.",
  category: "adjust",
  tags: ["convert vdb", "vdb", "sdf", "isosurface", "marching cubes", "polygons", "offset", "round", "solid", "mesh", "3d", "geometry"],
  icon: "Cuboid",
  runsOn: "portable",
  capabilities: ["assets"],
  inputs: {
    geometry: { kind: "data", type: "geometry", description: "Volumes to turn into meshes. Everything else passes through." },
    isovalue: { kind: "data", type: "float", default: 0, description: "For distance volumes: where to put the surface. 0 is the original; above 0 grows the solid and rounds its outer corners, below 0 shrinks it. In world units." },
    fogIsovalue: { kind: "data", type: "float", default: 0.5, description: "For density volumes: the surface goes where the density passes this. Higher gives a smaller solid." },
  },
  outputs: { geometry: { kind: "data", type: "geometry", description: "What passed through, then the new solids. They have no N; add a Normal node for smooth shading." } },
  props: {
    name: { type: "string", default: "", label: "Name", description: "Only volumes of this name; empty is every volume. The others stay volumes." },
  },
} as const satisfies NodeDefinition;

export const volumeNodeDefinitions = Object.freeze([
  ["cascade.geo.MeshToVolume", meshToVolumeDefinition],
  ["cascade.geo.VolumeToMesh", volumeToMeshDefinition],
] as const);
