import type { NodeDefinition, NodeExecutionContext } from "@cascade/contracts";

import type { DefinitionNodeRegistration } from "../../types.js";

/**
 * `cascade.core.Look` — a table of named looks, one bundle out.
 *
 * Built 2026-12-01 from Winter Skies: six stills of one sky node were six
 * copies of the node, each carrying the same 47 props with a few changed. A
 * look is a named set of values for one node; the table lives here, the node
 * that renders it exists once, and `index` chooses (or animates between) them.
 *
 * The bundle goes to any node that reads bundle fields: `ch("look.hour")` on a
 * prop, with the Look wired into that node's `look` input, or a `Pick` for one
 * field. Nothing here is specific to skies.
 *
 * Blend: `index` is a float. 2.25 is a quarter of the way from look 2 to look
 * 3. Numbers and number lists mix linearly; a field named in `circular` (hue
 * angles) mixes the short way round the circle; anything else (text, booleans)
 * holds look i until the halfway point, then switches to look i+1. Key `index`
 * to crossfade over time.
 */

const lookDefinition = {
  apiVersion: 1,
  label: "Look",
  description:
    "A table of named looks (each a bundle of values) and the one at `index`; a fractional index crossfades between neighbours. Read the bundle with ch(\"look.field\") on a node's prop, or Pick.",
  category: "data",
  tags: ["look", "preset", "variant", "bundle", "table", "crossfade", "blend", "named", "state"],
  icon: "Palette",
  runsOn: "portable",
  inputs: {},
  outputs: {
    bundle: { kind: "data", type: "bundle", description: "The fields of the look at `index`, blended with the next look by the fractional part." },
    name: { kind: "data", type: "string", description: "Name of the nearest look. Wire it to Export Batch `label` to name a file after its look." },
    index: { kind: "data", type: "int", description: "Index of the nearest look." },
    count: { kind: "data", type: "int", description: "How many looks the table holds." },
  },
  props: {
    looks: {
      type: "string",
      default: "[]",
      control: "textarea",
      label: "Looks",
      description:
        'JSON array, one object per look: [{"name":"dawn","hour":6.5,"fog":0.2},{"name":"noon","hour":12}]. `name` names the look; every other field goes into the bundle. A field missing from one look takes the other look\'s value.',
    },
    index: {
      type: "float",
      default: 0,
      label: "Index",
      description: "0-based look to output. 2.25 blends 25% of the way from look 2 to look 3. Drive it with $F or key it to crossfade.",
    },
    wrap: {
      type: "bool",
      default: false,
      label: "Wrap",
      description: "Past the last look, blend back to the first and repeat. Off: hold at the ends.",
    },
    circular: {
      type: "string",
      default: "",
      label: "Circular fields",
      description: "Comma-separated field names that are angles in degrees, blended the short way round (359 to 1 passes through 0). `*Hue` matches every field ending in Hue.",
    },
  },
} as const satisfies NodeDefinition;

type Look = Record<string, unknown>;

/** The table, parsed; a plain sentence on a malformed one. */
export function parseLooks(text: string): Look[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text || "[]");
  } catch (error) {
    throw new Error(`cascade.core.Look: "looks" is not valid JSON (${(error as Error).message})`);
  }
  if (!Array.isArray(parsed) || parsed.some((entry) => entry === null || typeof entry !== "object" || Array.isArray(entry))) {
    throw new Error('cascade.core.Look: "looks" must be a JSON array of objects, one per look');
  }
  return parsed as Look[];
}

function isCircular(field: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => (pattern.startsWith("*") ? field.endsWith(pattern.slice(1)) : field === pattern));
}

const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

function mixAngle(a: number, b: number, t: number): number {
  const delta = ((((b - a) % 360) + 540) % 360) - 180;
  return (((a + delta * t) % 360) + 360) % 360;
}

function mixValue(a: unknown, b: unknown, t: number, circular: boolean): unknown {
  if (typeof a === "number" && typeof b === "number") return circular ? mixAngle(a, b, t) : mix(a, b, t);
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v) => typeof v === "number") && b.every((v) => typeof v === "number")) {
    return (a as number[]).map((v, i) => mix(v, (b as number[])[i]!, t));
  }
  return t < 0.5 ? a : b;
}

/** The bundle at a fractional index, and the nearest look's position and name. */
export function blendLooks(
  looks: readonly Look[],
  position: number,
  wrap: boolean,
  circularFields: readonly string[],
): { bundle: Record<string, unknown>; name: string; index: number } {
  const count = looks.length;
  if (count === 0) return { bundle: {}, name: "", index: 0 };
  const limit = wrap ? count : count - 1;
  let at = Number.isFinite(position) ? position : 0;
  at = wrap ? ((at % count) + count) % count : Math.min(Math.max(at, 0), limit);
  const lower = Math.min(Math.floor(at), count - 1);
  const t = at - lower;
  const a = looks[lower]!;
  const b = looks[(lower + 1) % count]!;
  const bundle: Record<string, unknown> = {};
  for (const field of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (field === "name") continue;
    if (!(field in b) || t === 0) bundle[field] = a[field];
    else if (!(field in a)) bundle[field] = b[field];
    else bundle[field] = mixValue(a[field], b[field], t, isCircular(field, circularFields));
  }
  const nearest = t < 0.5 ? lower : (lower + 1) % count;
  const label = looks[nearest]!.name;
  return { bundle, name: typeof label === "string" ? label : String(nearest), index: nearest };
}

export function executeLook(context: NodeExecutionContext<typeof lookDefinition>): void {
  const { props, outputs } = context;
  const looks = parseLooks(props.looks);
  const circular = props.circular.split(",").map((part) => part.trim()).filter(Boolean);
  const result = blendLooks(looks, props.index, props.wrap, circular);
  outputs.bundle.set(result.bundle);
  outputs.name.set(result.name);
  outputs.index.set(result.index);
  outputs.count.set(looks.length);
}

export const lookRegistration = {
  kind: "definition-v1",
  moduleId: "cascade.core.Look",
  definition: lookDefinition,
  loadExecute: async () => executeLook,
} satisfies DefinitionNodeRegistration<typeof lookDefinition>;
