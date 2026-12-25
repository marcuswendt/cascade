import type { NodeDefinition } from "@cascade/contracts";

/**
 * The nodes that choose and edit parts of a geometry. Apart from
 * `definitions.ts` for the same reason as `solidDefinitions.ts`: first paint.
 */

const geometry = { geometry: { kind: "data", type: "geometry" } } as const;

export const groupDefinition = {
  apiVersion: 1,
  label: "Group",
  description: "Name a set of points or primitives, chosen by pattern, attribute value, bounding box or direction. An element must pass every test that is on.",
  category: "adjust",
  tags: ["select", "selection", "subset", "pattern", "bounding", "normal", "3d", "geometry"],
  icon: "Group",
  runsOn: "portable",
  inputs: {
    geometry: { kind: "data", type: "geometry" },
    size: { kind: "data", type: "vec3", default: [1, 1, 1], description: "Size of the bounding box." },
    center: { kind: "data", type: "vec3", default: [0, 0, 0], description: "Centre of the bounding box." },
    direction: { kind: "data", type: "vec3", default: [0, 1, 0], description: "The way the wanted elements face; any length above zero." },
    spreadAngle: { kind: "data", type: "float", default: 45, min: 0, max: 180, description: "Degrees a normal may lean from Direction." },
  },
  outputs: geometry,
  props: {
    groupName: { type: "string", default: "group1", label: "Group Name", description: "Letters, digits and _, not starting with a digit." },
    groupType: {
      type: "string",
      default: "primitive",
      label: "Group Type",
      control: "select",
      options: [{ value: "primitive", label: "Primitives" }, { value: "point", label: "Points" }],
      description: "What the group holds.",
    },
    initialMerge: {
      type: "string",
      default: "replace",
      label: "Initial Merge",
      control: "select",
      options: [
        { value: "replace", label: "Replace Existing" },
        { value: "union", label: "Union With Existing" },
        { value: "intersect", label: "Intersect With Existing" },
        { value: "subtract", label: "Subtract From Existing" },
      ],
      description: "How the result joins a group of the same name and type. A group that is not there counts as empty.",
    },
    baseGroup: { type: "string", default: "", label: "Base Group", description: "Which elements to start from; empty is all. Group names (leaf*), numbers (0-9, 0-100:2) or attributes (@name=leaf*, @P.y>0), separated by spaces. ! adds the rest, ^ removes, & keeps only." },
    bounding: { type: "bool", default: false, label: "Keep in Bounding Box", description: "Keep only elements inside the box of Size and Center, its surface included." },
    includePartial: { type: "bool", default: false, label: "Include Partially Contained", description: "Count a primitive as inside when any of its points is, not all of them." },
    normals: { type: "bool", default: false, label: "Keep by Normals", description: "Keep only elements facing Direction. Points use N, or the average of their faces without one; curves and loose points face nowhere." },
    opposite: { type: "bool", default: false, label: "Include Opposite Direction", description: "Also keep elements facing the other way." },
  },
} as const satisfies NodeDefinition;

export const deleteDefinition = {
  apiVersion: 1,
  label: "Delete",
  description: "Remove a group of points or primitives, or everything but the group.",
  category: "adjust",
  tags: ["blast", "remove", "isolate", "group", "cull", "3d", "geometry"],
  icon: "Trash2",
  runsOn: "portable",
  inputs: geometry,
  outputs: { geometry: { kind: "data", type: "geometry", description: "What is left, in its old order, with its attributes and groups. N is not recomputed." } },
  props: {
    group: { type: "string", default: "", label: "Group", description: "Group names or any pattern the Group node's Base Group takes. Empty deletes nothing." },
    groupType: {
      type: "string",
      default: "guess",
      label: "Group Type",
      control: "select",
      options: [{ value: "guess", label: "Guess from Group" }, { value: "primitive", label: "Primitives" }, { value: "point", label: "Points" }],
      description: "What the group holds. Deleting a point deletes every primitive that uses it.",
    },
    deleteNonSelected: { type: "bool", default: false, label: "Delete Non Selected", description: "Keep the group and delete the rest." },
    keepPoints: { type: "bool", default: false, label: "Keep Points", description: "Leave the points that only deleted primitives used." },
    deleteUnusedGroups: { type: "bool", default: false, label: "Delete Unused Groups", description: "Remove groups left with no members." },
  },
} as const satisfies NodeDefinition;

export const controlNodeDefinitions = Object.freeze([
  ["cascade.geo.Group", groupDefinition],
  ["cascade.geo.Delete", deleteDefinition],
] as const);
