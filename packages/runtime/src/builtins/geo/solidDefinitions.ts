import type { NodeDefinition } from "@cascade/contracts";

/**
 * The solid-model nodes' declarations, apart from `definitions.ts` because that
 * file is in Studio's first-paint bundle and these do not fit its budget.
 */

const geometry = { geometry: { kind: "data", type: "geometry" } } as const;
const center = { kind: "data", type: "vec3", default: [0, 0, 0] } as const;
const axis = {
  type: "string",
  default: "y",
  label: "Orientation",
  control: "select",
  options: ["x", "y", "z"],
  description: "The axis the shape is built around.",
} as const;
const divisions = (value: number, min: number, description: string) =>
  ({ kind: "data", type: "int", default: value, min, step: 1, description }) as const;

export const boxDefinition = {
  apiVersion: 1,
  label: "Box",
  description: "A closed solid box of shared-point quads.",
  category: "generate",
  tags: ["cube", "solid", "mesh", "3d", "model"],
  icon: "Box",
  runsOn: "portable",
  inputs: {
    size: { kind: "data", type: "vec3", default: [1, 1, 1], description: "Width, height and depth; each above zero." },
    center,
    divisions: { kind: "data", type: "vec3i", default: [1, 1, 1], min: 1, description: "Faces along x, y and z." },
  },
  outputs: geometry,
} as const satisfies NodeDefinition;

export const sphereDefinition = {
  apiVersion: 1,
  label: "Sphere",
  description: "A closed solid sphere or ellipsoid of rows and columns.",
  category: "generate",
  tags: ["ball", "ellipsoid", "solid", "mesh", "3d", "model"],
  icon: "Globe",
  runsOn: "portable",
  inputs: {
    radius: { kind: "data", type: "vec3", default: [1, 1, 1], description: "Radius along x, y and z; each above zero." },
    center,
    rows: divisions(13, 3, "Rings of points from pole to pole, both poles included."),
    columns: divisions(24, 3, "Divisions around the axis."),
  },
  outputs: geometry,
  props: { axis },
} as const satisfies NodeDefinition;

export const tubeDefinition = {
  apiVersion: 1,
  label: "Tube",
  description: "A cylinder, or a cone when one radius is zero. A closed solid while End Caps is on.",
  category: "generate",
  tags: ["cylinder", "cone", "pipe", "solid", "mesh", "3d", "model"],
  icon: "Cylinder",
  runsOn: "portable",
  inputs: {
    radius: { kind: "data", type: "vec2", default: [1, 1], description: "Top radius, then bottom radius. Zero at one end makes a cone." },
    height: { kind: "data", type: "float", default: 1, description: "Length along the axis; above zero." },
    center,
    rows: divisions(2, 2, "Rings of points along the height, both ends included."),
    columns: divisions(12, 3, "Divisions around the axis."),
  },
  outputs: geometry,
  props: {
    axis,
    caps: { type: "bool", default: true, label: "End Caps", description: "Close each open end with one polygon. Off leaves an open surface, which a boolean refuses." },
  },
} as const satisfies NodeDefinition;

export const torusDefinition = {
  apiVersion: 1,
  label: "Torus",
  description: "A closed solid ring.",
  category: "generate",
  tags: ["ring", "donut", "solid", "mesh", "3d", "model"],
  icon: "Torus",
  runsOn: "portable",
  inputs: {
    radius: { kind: "data", type: "vec2", default: [1, 0.5], description: "Ring radius, then cross-section radius, which must be the smaller." },
    center,
    rows: divisions(24, 3, "Divisions along the ring."),
    columns: divisions(12, 3, "Divisions around the cross-section."),
  },
  outputs: geometry,
  props: { axis },
} as const satisfies NodeDefinition;

export const gridDefinition = {
  apiVersion: 1,
  label: "Grid",
  description: "A flat open sheet of quads. Not a solid.",
  category: "generate",
  tags: ["plane", "sheet", "mesh", "3d", "model"],
  icon: "Grid3x3",
  runsOn: "portable",
  inputs: {
    size: { kind: "data", type: "vec2", default: [10, 10], description: "Width along the columns, then depth along the rows. On ZX, width runs along x." },
    center,
    rows: divisions(10, 2, "Lines of points along the depth, one more than the faces between them."),
    columns: divisions(10, 2, "Lines of points along the width."),
  },
  outputs: geometry,
  props: {
    plane: {
      type: "string",
      default: "zx",
      label: "Orientation",
      control: "select",
      options: [
        { value: "xy", label: "XY Plane - faces +Z" },
        { value: "yz", label: "YZ Plane - faces +X" },
        { value: "zx", label: "ZX Plane - faces +Y" },
      ],
      description: "The plane the sheet lies in.",
    },
  },
} as const satisfies NodeDefinition;

export const transform3DDefinition = {
  apiVersion: 1,
  label: "Transform 3D",
  description: "Scale, rotate and translate geometry in three dimensions about a pivot.",
  category: "adjust",
  tags: ["move", "rotate", "scale", "mirror", "pivot", "3d", "geometry"],
  icon: "Move3d",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry", description: "2D geometry is lifted to z = 0 first." },
    translate: { kind: "data", type: "vec3", default: [0, 0, 0] },
    rotate: { kind: "data", type: "vec3", default: [0, 0, 0], description: "Degrees about x, y and z, counter-clockwise seen from the positive end of the axis." },
    scale: { kind: "data", type: "vec3", default: [1, 1, 1], description: "A negative value mirrors, and the faces are rewound to stay outward." },
    uniformScale: { kind: "data", type: "float", default: 1, description: "Multiplies all three scales." },
    pivot: { kind: "data", type: "vec3", default: [0, 0, 0], description: "The point scale and rotation leave in place." },
  },
  outputs: geometry,
  props: {
    rotateOrder: {
      type: "string",
      default: "xyz",
      label: "Rotate Order",
      control: "select",
      options: ["xyz", "xzy", "yxz", "yzx", "zxy", "zyx"],
      description: "The order the axis rotations are applied in, first letter first.",
    },
  },
} as const satisfies NodeDefinition;

export const normalDefinition = {
  apiVersion: 1,
  label: "Normal",
  description: "Compute the N attribute from the faces.",
  category: "adjust",
  tags: ["normals", "smooth", "cusp", "shading", "3d", "geometry"],
  icon: "ArrowUpFromLine",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry" },
    cuspAngle: { kind: "data", type: "float", default: 60, min: 0, max: 180, description: "Degrees. Edges sharper than this stay hard. Used on vertices only." },
  },
  outputs: geometry,
  props: {
    level: {
      type: "string",
      default: "vertex",
      label: "Add Normals to",
      control: "select",
      options: ["point", "vertex", "primitive"],
      description: "Where N is written; N on the other levels is removed.",
    },
    weighting: {
      type: "string",
      default: "angle",
      label: "Weighting Method",
      control: "select",
      options: [
        { value: "angle", label: "By Vertex Angle" },
        { value: "equal", label: "Each Vertex Equally" },
        { value: "area", label: "By Face Area" },
      ],
      description: "How much each face around a point counts.",
    },
    reverse: { type: "bool", default: false, label: "Reverse Normals", description: "Point the computed normals inwards. The faces keep their winding." },
  },
} as const satisfies NodeDefinition;

export const meshCheckDefinition = {
  apiVersion: 1,
  label: "Mesh Check",
  description: "Report whether geometry is a closed solid, and where it is not.",
  category: "analysis",
  tags: ["validate", "watertight", "manifold", "volume", "solid", "3d", "geometry"],
  icon: "ShieldCheck",
  runsOn: "portable",
  inputs: { geometry: { kind: "data", type: "geometry" } },
  outputs: {
    geometry: { kind: "data", type: "geometry", description: "The input, unchanged." },
    solid: { kind: "data", type: "bool", description: "Closed, wound outwards, no edge shared by more than two faces, and with a volume." },
    volume: { kind: "data", type: "float", description: "In cubed units; 0 when the mesh is open or its winding disagrees, and the report's volume is then null." },
    parts: { kind: "data", type: "int", description: "Shells of faces joined edge to edge, cavities included." },
    report: { kind: "data", type: "object", description: "closed, manifold, winding, faceCount, openEdges, nonManifoldEdges, area, volume, bounds, parts, cavities and problems, each problem with a message and its first places." },
  },
  props: {
    requireSolid: { type: "bool", default: false, label: "Stop When Not Solid", description: "Fail the run with the problems instead of only reporting them." },
  },
} as const satisfies NodeDefinition;

export const booleanDefinition = {
  apiVersion: 1,
  label: "Boolean",
  description: "Join, intersect or cut closed solids. Input B may hold many cutters, overlapping or not.",
  category: "composite",
  tags: ["union", "intersect", "subtract", "difference", "cut", "csg", "solid", "mesh", "3d"],
  icon: "Combine",
  runsOn: "portable",
  capabilities: ["assets"],
  inputs: {
    a: { kind: "data", type: "geometry", description: "Set A: one or more closed solids." },
    b: { kind: "data", type: "geometry", description: "Set B: one or more closed solids." },
  },
  outputs: { geometry: { kind: "data", type: "geometry", description: "Triangles. Attributes and groups come from the source faces; new corners interpolate numbers." } },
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
      description: "Subtract removes B from A.",
    },
    cutGroup: { type: "string", default: "cut", label: "Cut Group", description: "Primitive group for the faces B leaves in a subtract or an intersect. Empty makes none." },
  },
} as const satisfies NodeDefinition;

export const solidNodeDefinitions = Object.freeze([
  ["cascade.geo.Box", boxDefinition],
  ["cascade.geo.Sphere", sphereDefinition],
  ["cascade.geo.Tube", tubeDefinition],
  ["cascade.geo.Torus", torusDefinition],
  ["cascade.geo.Grid", gridDefinition],
  ["cascade.geo.Transform3D", transform3DDefinition],
  ["cascade.geo.Normal", normalDefinition],
  ["cascade.geo.MeshCheck", meshCheckDefinition],
  ["cascade.geo.Boolean", booleanDefinition],
] as const);
