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
    divisions: { kind: "data", type: "int", default: 64, min: 1, step: 1, description: "Voxels along the longest side when Size By is Divisions. Twice as many keeps finer detail and takes about eight times the memory." },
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
  description: "Turn volumes into closed solids of triangles. Works up to the largest volume, 512 samples a side; memory and time follow the area of the surface.",
  category: "adjust",
  tags: ["convert vdb", "vdb", "sdf", "isosurface", "marching cubes", "polygons", "offset", "round", "solid", "mesh", "3d", "geometry"],
  icon: "Cuboid",
  runsOn: "portable",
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

export const volumeReshapeDefinition = {
  apiVersion: 1,
  label: "Volume Reshape",
  description: "Grow, shrink, hollow out or tidy the solids in distance volumes. The grid grows by itself when a solid needs more room.",
  category: "adjust",
  tags: ["vdb reshape sdf", "vdb", "sdf", "dilate", "erode", "close", "open", "shell", "offset", "thicken", "hollow", "round", "volume", "3d", "geometry"],
  icon: "Maximize2",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry", description: "Distance volumes, from MeshToVolume. A density volume is refused; meshes and the volumes that Name leaves out pass through." },
    distance: { kind: "data", type: "float", default: 0.1, min: 0, description: "How far the surface moves, in world units. Fill Gaps closes gaps up to twice this wide, and Remove Thin Parts takes away parts up to twice this thick. Shell does not use it." },
    thickness: { kind: "data", type: "float", default: 0.1, min: 0, description: "For Shell: how thick the wall is, in world units. A wall under 1.5 voxels is refused, because it would have holes." },
  },
  outputs: { geometry: { kind: "data", type: "geometry", description: "The same geometry with the volumes reshaped. A solid that shrinks to nothing leaves an empty volume." } },
  props: {
    operation: {
      type: "string",
      default: "dilate",
      label: "Operation",
      control: "select",
      options: [
        { value: "dilate", label: "Grow" },
        { value: "erode", label: "Shrink" },
        { value: "close", label: "Fill Gaps" },
        { value: "open", label: "Remove Thin Parts" },
        { value: "shell", label: "Shell" },
      ],
      description: "Grow rounds outer corners and Shrink keeps them sharp. Fill Gaps grows and then shrinks, so narrow slots and holes fill up. Remove Thin Parts shrinks and then grows, which also rounds outer corners. Shell leaves a hollow wall.",
    },
    side: {
      type: "string",
      default: "inside",
      label: "Wall Side",
      control: "select",
      options: [{ value: "inside", label: "Inside" }, { value: "centered", label: "Centred" }, { value: "outside", label: "Outside" }],
      description: "For Shell: where the wall lies. Inside keeps the outer size, Outside keeps the size of the hollow, and Centred puts half on each side.",
    },
    name: { type: "string", default: "", label: "Name", description: "Only volumes of this name; empty is every volume. The others stay as they are." },
  },
} as const satisfies NodeDefinition;

export const volumeSmoothDefinition = {
  apiVersion: 1,
  label: "Volume Smooth",
  description: "Smooth the surfaces in distance volumes: bumps, dents and hard joins soften, and the overall size stays almost the same.",
  category: "adjust",
  tags: ["vdb smooth sdf", "vdb", "sdf", "gaussian", "blur", "relax", "round", "fillet", "soften", "volume", "3d", "geometry"],
  icon: "Waves",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry", description: "Distance volumes, from MeshToVolume. A density volume is refused; meshes and the volumes that Name leaves out pass through." },
    radius: { kind: "data", type: "float", default: 0.1, min: 0, description: "Bumps and dents smaller than about this go, and edges round off by about as much. In world units, so it looks the same at any number of divisions. Parts thinner than this may vanish." },
  },
  outputs: { geometry: { kind: "data", type: "geometry", description: "The same geometry with the volumes smoothed." } },
  props: {
    name: { type: "string", default: "", label: "Name", description: "Only volumes of this name; empty is every volume. The others stay as they are." },
  },
} as const satisfies NodeDefinition;

export const volumeCombineDefinition = {
  apiVersion: 1,
  label: "Volume Combine",
  description: "Join, intersect or subtract the solids in distance volumes, with a hard edge or a soft, rounded join.",
  category: "composite",
  tags: ["vdb combine", "vdb", "sdf", "union", "intersect", "subtract", "difference", "smooth union", "soft join", "blend", "fillet", "metaballs", "boolean", "csg", "volume", "3d", "geometry"],
  icon: "Combine",
  runsOn: "portable",
  inputs: {
    a: { kind: "data", type: "geometry", description: "Set A: one or more distance volumes, from MeshToVolume. A density volume is refused; meshes and the volumes that Name leaves out pass through." },
    b: { kind: "data", type: "geometry", description: "Set B: the same. Its voxels may be of another size or turned." },
    blend: { kind: "data", type: "float", default: 0, min: 0, description: "How wide the join is rounded, in world units. 0 is a hard edge. Surfaces further from the other solid than this stay where they are. Faces of A and B that lie in one plane rise by up to a sixth of this where they overlap." },
  },
  outputs: { geometry: { kind: "data", type: "geometry", description: "One distance volume, in the place of A's first: its name and grid directions, at the finest voxel size of all. Then everything else in A, and in B. When nothing is left, the volume is empty." } },
  props: {
    operation: {
      type: "string",
      default: "union",
      label: "Operation",
      control: "select",
      options: [
        { value: "union", label: "Union" },
        { value: "intersect", label: "Intersect" },
        { value: "subtract", label: "Subtract" },
      ],
      description: "Subtract removes B from A. Several volumes on one side are first united, with a hard edge.",
    },
    name: { type: "string", default: "", label: "Name", description: "Only volumes of this name, on both sides; empty is every volume. The others stay as they are." },
  },
} as const satisfies NodeDefinition;

export const convertVolumeDefinition = {
  apiVersion: 1,
  label: "Convert Volume",
  description: "Turn distance volumes into density, for fog, or density volumes into distances, for nodes that reshape, smooth or combine solids.",
  category: "adjust",
  tags: ["convert vdb", "vdb", "sdf", "sdf to fog", "fog to sdf", "distance field", "density", "volume", "3d", "geometry"],
  icon: "ArrowRightLeft",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry", description: "Volumes to convert. One that is of the wanted kind already passes through, and so do meshes and the volumes that Name leaves out." },
    falloff: { kind: "data", type: "float", default: 0, min: 0, description: "To Density: how wide the fall from 1 inside to 0 outside is, half on each side of the surface, in world units. 0 is two voxels, as in MeshToVolume." },
    threshold: { kind: "data", type: "float", default: 0.5, min: 0, description: "To Distance: the surface goes where the density passes this, above zero. Higher gives a smaller solid." },
  },
  outputs: { geometry: { kind: "data", type: "geometry", description: "The same geometry with the volumes converted, under the names they had. The grid grows where a solid or its falloff needs room." } },
  props: {
    to: {
      type: "string",
      default: "density",
      label: "To",
      control: "select",
      options: [{ value: "density", label: "Density" }, { value: "distance", label: "Distance" }],
      description: "Density is 1 inside and 0 outside, like fog. Distance is to the surface, negative inside.",
    },
    name: { type: "string", default: "", label: "Name", description: "Only volumes of this name; empty is every volume. The others stay as they are." },
  },
} as const satisfies NodeDefinition;

export const pointsToVolumeDefinition = {
  apiVersion: 1,
  label: "Points to Volume",
  description: "Turn points or particles into one solid or cloud: a sphere at every point, melted together as far as Blend reaches.",
  category: "adjust",
  tags: ["vdb from particles", "vdb", "particle fluid surface", "sdf", "metaballs", "blobs", "fluid", "melt", "spheres", "cloud", "fog", "voxel", "volume", "3d", "geometry"],
  icon: "Droplets",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry", description: "Any geometry; only its points count. 2D points lie at z = 0." },
    radius: { kind: "data", type: "float", default: 0.1, min: 0, description: "Radius of the sphere at each point, in world units, times the point's pscale where it has one. A radius under one voxel is refused, because the sphere would vanish or break up; a point with a pscale of 0 is left out." },
    blend: { kind: "data", type: "float", default: 0, min: 0, description: "Melts neighbouring points together: fills every crease and gap that a ball of this radius cannot get into. 0 leaves hard creases. In world units. It never swells a sphere, however many points lie on each other." },
    divisions: { kind: "data", type: "int", default: 64, min: 1, step: 1, description: "Voxels along the longest side when Size By is Divisions. Twice as many keeps finer detail and takes about eight times the memory." },
    voxelSize: { kind: "data", type: "float", default: 0.1, min: 0, description: "Side of one voxel when Size By is Voxel Size, above zero. Smaller keeps finer detail." },
    padding: { kind: "data", type: "int", default: 3, min: 1, step: 1, description: "Empty voxels around the spheres. Leave more room than VolumeToMesh's Isovalue grows them by, or the result is cut flat." },
  },
  outputs: { geometry: { kind: "data", type: "geometry", description: "One volume. The points and what they belonged to are not kept, apart from detail attributes. No points give empty geometry." } },
  props: {
    sizeBy: {
      type: "string",
      default: "divisions",
      label: "Size By",
      control: "select",
      options: [{ value: "divisions", label: "Divisions" }, { value: "voxelSize", label: "Voxel Size" }],
      description: "Divisions fits the voxels to the points and their spheres. Voxel Size keeps them the same size whatever the points do, which is steadier when they move.",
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

export const volumeNodeDefinitions = Object.freeze([
  ["cascade.geo.MeshToVolume", meshToVolumeDefinition],
  ["cascade.geo.VolumeToMesh", volumeToMeshDefinition],
  ["cascade.geo.VolumeReshape", volumeReshapeDefinition],
  ["cascade.geo.VolumeSmooth", volumeSmoothDefinition],
  ["cascade.geo.VolumeCombine", volumeCombineDefinition],
  ["cascade.geo.ConvertVolume", convertVolumeDefinition],
  ["cascade.geo.PointsToVolume", pointsToVolumeDefinition],
] as const);
