import { isGeometrySerialized } from "./geometry.js";
import { suggestName } from "./bundle.js";
import { ALSO_ACCEPTED_TYPES, CORE_TYPES, isRetiredType, TYPE_COMPONENTS, type JsonValue } from "./values.js";
import type { NodeCapabilityName } from "./capabilities.js";
import {
  NODE_CATEGORIES,
  NODE_SHAPES,
  type NodeDefinition,
  type RuntimeEnvironment,
} from "./definition.js";

export interface Diagnostic {
  readonly phase: string;
  readonly code: string;
  readonly message: string;
  readonly path?: string;
  readonly file?: string;
  readonly line?: number;
  readonly column?: number;
}
const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_]*$/;
const NAMESPACED = /^[a-z][a-z0-9-]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/;
const RESERVED = new Set(["__proto__", "prototype", "constructor"]);
const CORE = new Set<string>(CORE_TYPES);
const CONTROLS = new Set(["number", "slider", "range", "int", "boolean", "text", "textarea", "select", "vector", "matrix", "color", "image", "asset"]);
/**
 * The capabilities a definition may *declare* for each environment. Declaring
 * one is not the same as a host installing it — `MediaCapability` is declared
 * here and implemented by nobody — so anything deciding whether a graph can
 * actually run must ask the host, and use this only to classify which host a
 * capability belongs to.
 */
export const CAPABILITIES_BY_ENVIRONMENT: Record<
  RuntimeEnvironment,
  readonly NodeCapabilityName[]
> = {
  portable: ["assets", "media", "gpu"],
  browser: ["assets", "media", "gpu"],
  server: ["files", "assets", "media", "python", "shell", "gpu"],
};
const ALLOWED = CAPABILITIES_BY_ENVIRONMENT;
const fields = (names: string) => new Set(names.split(" "));
const TOP_FIELDS = fields(
  "apiVersion runsOn container capabilities optionalCapabilities gpuLimits source ioBound requires keys label description why category tags replaces version icon shape inputs outputs props",
);
const DATA_FIELDS = fields(
  "kind type default description variadic alsoAccepts min max step accept control options schema fields",
);
const OUTPUT_FIELDS = fields("kind type description schema fields");
const PROP_FIELDS = fields(
  "type default label description min max step accept control options expression action file",
);

function diagnostic(code: string, message: string, path?: string): Diagnostic {
  return { phase: "definition", code: `definition/${code}`, message, path };
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function validType(type: unknown): type is string {
  return typeof type === "string" && (CORE.has(type) || isRetiredType(type) || NAMESPACED.test(type));
}
function finiteJson(value: unknown): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(finiteJson);
  return isRecord(value) && Object.values(value).every(finiteJson);
}
/**
 * The Cascade release that first accepted each definition field added after
 * 0.12. A node written for a newer Cascade names a field an older one does not
 * know, and the bare "is not allowed" does not say the node is fine and the
 * Cascade is old. Add a row whenever a field is added to the sets above.
 */
const DEFINITION_FIELD_SINCE: Readonly<Record<string, string>> = {
  gpuLimits: "0.12.0",
  replaces: "0.16.0",
  ioBound: "0.20.1",
  requires: "0.23.0",
  keys: "0.23.0",
  file: "0.23.0",
  version: "0.26.3",
  alsoAccepts: "0.27.0",
  shape: "0.27.0",
  optionalCapabilities: "0.28.0",
};

function unknownFields(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: string,
): Diagnostic[] {
  return Object.keys(value)
    .filter((key) => !allowed.has(key))
    .map((key) => {
      const since = Object.prototype.hasOwnProperty.call(DEFINITION_FIELD_SINCE, key)
        ? DEFINITION_FIELD_SINCE[key]
        : undefined;
      const near = suggestName(key, allowed);
      const hint = since
        ? ` — "${key}" needs Cascade ${since} or newer; upgrade Cascade (npm install cascade@latest)`
        : near
          ? ` — did you mean "${near}"? If it is a field from a newer Cascade, upgrade Cascade`
          : " — if this node was written for a newer Cascade, upgrade Cascade";
      return diagnostic("unknown-field", `${path}.${key} is not allowed${hint}`, `${path}.${key}`);
    });
}
function defaultMatches(type: string, value: unknown): boolean {
  if (!finiteJson(value)) return false;
  // Without this case a geometry default falls through the length table below
  // and any JSON value at all passes, which is the hole the four scalar cases
  // exist to close. A default that cannot be validated is not a default.
  if (type === "geometry") return isGeometrySerialized(value);
  if (type === "float") return typeof value === "number";
  if (type === "int") return typeof value === "number";
  if (type === "bool") return typeof value === "boolean";
  if (type === "string") return typeof value === "string";
  const length = TYPE_COMPONENTS[type];
  return (
    length === undefined ||
    (Array.isArray(value) &&
      value.length === length &&
      value.every((item) =>
        type.endsWith("i") ? Number.isInteger(item) : typeof item === "number",
      ))
  );
}

export function validateNodeDefinition(value: unknown): readonly Diagnostic[] {
  if (!isRecord(value))
    return [diagnostic("not-object", "Definition must be an object")];
  const result = unknownFields(value, TOP_FIELDS, "definition");
  const add = (code: string, message: string, path?: string) =>
    result.push(diagnostic(code, message, path));
  const environment = value.runsOn;
  if (value.apiVersion !== 1)
    add("api-version", "apiVersion must be 1", "apiVersion");
  if (!Object.prototype.hasOwnProperty.call(ALLOWED, String(environment)))
    add("environment", "runsOn must be portable, browser, or server", "runsOn");
  if (
    value.container !== undefined &&
    value.container !== "subnet" &&
    value.container !== "feedback" &&
    value.container !== "foreach"
  )
    add("invalid-container", "container must be subnet, feedback or foreach", "container");
  if (value.source !== undefined && value.source !== "live")
    add("invalid-source", "source must be \"live\" when present", "source");
  if (value.ioBound !== undefined && typeof value.ioBound !== "boolean")
    add("invalid-io-bound", "ioBound must be a boolean when present", "ioBound");
  if (
    value.requires !== undefined &&
    !(Array.isArray(value.requires) && value.requires.every((item) => item === "webgl2"))
  )
    add("invalid-requires", "requires must be an array of host features: \"webgl2\"", "requires");
  if (
    value.keys !== undefined &&
    !(Array.isArray(value.keys) && value.keys.every((item) => typeof item === "string" && item.length > 0))
  )
    add("invalid-keys", "keys must be an array of variable names; join alternatives with \"|\"", "keys");
  if (
    value.category !== undefined &&
    !(NODE_CATEGORIES as readonly unknown[]).includes(value.category)
  )
    add(
      "invalid-category",
      `category must be one of ${NODE_CATEGORIES.join(", ")}`,
      "category",
    );
  if (
    value.tags !== undefined &&
    !(
      Array.isArray(value.tags) &&
      value.tags.every((tag) => typeof tag === "string" && tag.length > 0)
    )
  )
    add("invalid-tags", "tags must be an array of non-empty strings", "tags");
  if (value.why !== undefined && (typeof value.why !== "string" || !value.why.trim()))
    add("invalid-why", "why must be one line of text: why existing nodes don't do", "why");
  if (value.shape !== undefined && !(NODE_SHAPES as readonly unknown[]).includes(value.shape))
    add("invalid-shape", `shape must be one of ${NODE_SHAPES.join(", ")}`, "shape");
  if (value.version !== undefined && !(Number.isInteger(value.version) && (value.version as number) >= 1))
    add("invalid-version", "version must be a positive integer (1, 2, 3...)", "version");
  if (value.replaces !== undefined) {
    const entries = Array.isArray(value.replaces) ? value.replaces : null;
    if (!entries) add("invalid-replaces", "replaces must be an array of { module, props?, set? }", "replaces");
    else
      entries.forEach((entry, index) => {
        const where = `replaces[${index}]`;
        const record = entry as Record<string, unknown> | null;
        if (!record || typeof record !== "object" || Array.isArray(record) || typeof record.module !== "string" || !record.module)
          return add("invalid-replaces", "each replaces entry needs a non-empty string module", where);
        for (const key of Object.keys(record))
          if (key !== "module" && key !== "props" && key !== "set" && key !== "ports")
            add("invalid-replaces", `replaces entry has unknown field "${key}" (module, props, set, ports)`, where);
        const ports = record.ports as Record<string, unknown> | undefined;
        if (ports !== undefined && (typeof ports !== "object" || ports === null || Array.isArray(ports) || Object.values(ports).some((to) => typeof to !== "string" || !to)))
          add("invalid-replaces", "ports must map old port names to new port names (strings)", `${where}.ports`);
        const props = record.props as Record<string, unknown> | undefined;
        if (props !== undefined && (typeof props !== "object" || props === null || Array.isArray(props) || Object.values(props).some((to) => typeof to !== "string" || !to)))
          add("invalid-replaces", "props must map old prop names to new prop names (strings)", `${where}.props`);
        const set = record.set as Record<string, unknown> | undefined;
        if (set !== undefined && (typeof set !== "object" || set === null || Array.isArray(set)))
          add("invalid-replaces", "set must be an object of prop values", `${where}.set`);
      });
  }

  const allowed = ALLOWED[environment as RuntimeEnvironment] ?? [];
  if (value.capabilities !== undefined && !Array.isArray(value.capabilities))
    add(
      "invalid-capabilities",
      "capabilities must be an array",
      "capabilities",
    );
  const seen = new Set<unknown>();
  for (const [index, capability] of (Array.isArray(value.capabilities)
    ? value.capabilities
    : []
  ).entries()) {
    const path = `capabilities.${index}`;
    if (
      !seen.has(capability) &&
      !allowed.includes(capability as NodeCapabilityName)
    )
      add(
        "capability-not-allowed",
        `${String(capability)} is not available on ${String(environment)}`,
        path,
      );
    if (seen.has(capability))
      add("duplicate-capability", `${String(capability)} is duplicated`, path);
    seen.add(capability);
  }

  if (value.gpuLimits !== undefined) {
    if (!seen.has("gpu"))
      add("gpu-limits-without-gpu", "gpuLimits needs the gpu capability", "gpuLimits");
    if (!isRecord(value.gpuLimits))
      add("invalid-gpu-limits", "gpuLimits must be an object of WebGPU limit names to numbers", "gpuLimits");
    else
      for (const [name, limit] of Object.entries(value.gpuLimits))
        if (typeof limit !== "number" || !Number.isFinite(limit) || limit < 0)
          add("invalid-gpu-limits", `gpuLimits.${name} must be a non-negative number`, `gpuLimits.${name}`);
  }

  const optional = value.optionalCapabilities;
  if (optional !== undefined && !Array.isArray(optional))
    add("invalid-capabilities", "optionalCapabilities must be an array", "optionalCapabilities");
  for (const [index, capability] of (Array.isArray(optional) ? optional : []).entries()) {
    const path = `optionalCapabilities.${index}`;
    if (capability !== "gpu")
      add("capability-not-optional", `${String(capability)} cannot be optional; only gpu can`, path);
    if (seen.has(capability))
      add("duplicate-capability", `${String(capability)} is duplicated`, path);
    seen.add(capability);
  }

  // Two namespaces, not one. An output is addressed in the other direction from
  // an input, so `geometry` in and `geometry` out is not ambiguous anywhere: the
  // document format names the two endpoints of a connection separately, the
  // runtime keys them as `source.outputName` and `target.inputName`, and
  // `NodeExecutionContext` hands a node `context.inputs` and `context.outputs`
  // as separate records. One shared namespace made "geometry in, geometry out"
  // inexpressible and forced every geometry operator to call its input `input`,
  // which Marcus overruled 2026-09-04: *"sounds weird, we need to allow this
  // case."*
  //
  // Inputs and props still share one namespace. Both feed a value *into* the
  // node from the same side, an unconnected input with a default is the same
  // control as a prop to whoever is looking at the node, and there is no
  // direction to tell them apart by. That one stays a collision.
  const inward = new Map<string, string>();
  const outward = new Map<string, string>();
  for (const section of ["inputs", "outputs", "props"] as const) {
    const entries = value[section];
    if (entries === undefined) continue;
    if (!isRecord(entries)) {
      add("invalid-section", `${section} must be an object`, section);
      continue;
    }
    for (const [name, raw] of Object.entries(entries)) {
      const path = `${section}.${name}`;
      if (!IDENTIFIER.test(name))
        add("invalid-name", `${name} is not a valid identifier`, path);
      if (RESERVED.has(name)) add("reserved-name", `${name} is reserved`, path);
      const names = section === "outputs" ? outward : inward;
      const previous = names.get(name);
      if (previous)
        add(
          "name-collision",
          `${name} is declared in ${previous} and ${section}`,
          path,
        );
      else names.set(name, section);
      if (!isRecord(raw)) {
        add("invalid-entry", `${path} must be an object`, path);
        continue;
      }

      const fields =
        section === "props"
          ? PROP_FIELDS
          : section === "outputs"
            ? OUTPUT_FIELDS
            : DATA_FIELDS;
      if (
        section !== "props" &&
        raw.kind !== "data" &&
        raw.kind !== "trigger"
      ) {
        add(
          "invalid-kind",
          `${path}.kind must be data or trigger`,
          `${path}.kind`,
        );
        result.push(...unknownFields(raw, fields, path));
        continue;
      }
      if (section !== "props" && raw.kind === "trigger") {
        if (
          Object.keys(raw).some(
            (key) => key !== "kind" && key !== "description",
          )
        )
          add(
            "trigger-extra",
            "Trigger ports allow only kind and description",
            path,
          );
        continue;
      }
      result.push(...unknownFields(raw, fields, path));
      if (
        "control" in raw &&
        (typeof raw.control !== "string" || !CONTROLS.has(raw.control))
      )
        add(
          "invalid-control",
          `${String(raw.control)} is not a Cascade control`,
          `${path}.control`,
        );
      if ("options" in raw && raw.control !== "select")
        add(
          "options-without-select",
          "options require the select control",
          `${path}.options`,
        );
      // A labelled option is `{ value, label }`. Checked because the failure
      // is cosmetic and silent: a malformed entry reaches the control and
      // renders as "[object Object]" rather than erroring, and the labelled
      // form exists precisely because a lost label lost a cost warning.
      if (Array.isArray(raw.options))
        for (const [index, option] of raw.options.entries()) {
          if (option === null || typeof option !== "object") continue;
          const entry = option as Record<string, unknown>;
          if (!("value" in entry))
            add(
              "invalid-option",
              "a labelled option needs a value",
              `${path}.options[${index}]`,
            );
          if (typeof entry.label !== "string" || !entry.label)
            add(
              "invalid-option",
              "a labelled option needs a non-empty label",
              `${path}.options[${index}].label`,
            );
          if ("disabled" in entry && typeof entry.disabled !== "boolean")
            add(
              "invalid-option",
              "disabled must be a boolean",
              `${path}.options[${index}].disabled`,
            );
        }
      const type = raw.type;
      if (!validType(type)) {
        add(
          "invalid-type",
          `${String(type)} is not a Cascade type`,
          `${path}.type`,
        );
        continue;
      }
      if (
        section === "inputs" &&
        "alsoAccepts" in raw &&
        (type !== "vec3" ||
          raw.variadic === true ||
          !Array.isArray(raw.alsoAccepts) ||
          !raw.alsoAccepts.every((item) => ALSO_ACCEPTED_TYPES.includes(item)))
      )
        add(
          "invalid-also-accepts",
          `alsoAccepts lists ${ALSO_ACCEPTED_TYPES.join(" or ")}, on a single vec3 input only`,
          `${path}.alsoAccepts`,
        );
      if (section !== "props") result.push(...bundleDiagnostics(raw, type, section, path));
      if (type === "texture" && environment === "server")
        add("texture-not-portable", "a server node cannot pass textures; use runsOn portable", `${path}.type`);
      if (
        type === "texture" && environment === "portable" &&
        !(Array.isArray(value.capabilities) && value.capabilities.includes("gpu"))
      )
        add("texture-needs-gpu", "a texture port needs capabilities: ['gpu']", `${path}.type`);
      if (type === "texture" && "default" in raw)
        add(
          "texture-default",
          "texture cannot have a default",
          `${path}.default`,
        );
      if (section === "props" && !("default" in raw))
        add("missing-default", "Props require defaults", `${path}.default`);
      if ("default" in raw && !finiteJson(raw.default))
        add(
          "invalid-default",
          "Default must be finite JSON",
          `${path}.default`,
        );
      else if ("default" in raw && !defaultMatches(type, raw.default))
        add(
          "default-type",
          `Default does not match ${type}`,
          `${path}.default`,
        );
      if (
        type === "int" &&
        "default" in raw &&
        (!Number.isFinite(raw.default) || !Number.isInteger(raw.default))
      )
        add(
          "non-integer",
          "Integer defaults must be finite integers",
          `${path}.default`,
        );
      if (
        "step" in raw &&
        (typeof raw.step !== "number" ||
          !Number.isFinite(raw.step) ||
          raw.step <= 0)
      )
        add("invalid-step", "step must be greater than zero", `${path}.step`);
      if (
        section === "props" &&
        "expression" in raw &&
        (typeof raw.expression !== "string" || raw.expression.length === 0)
      )
        add(
          "invalid-expression",
          "expression must be a non-empty string",
          `${path}.expression`,
        );
      if (section === "props" && "file" in raw && (raw.file !== true || type !== "string"))
        add("invalid-file", "file must be true, on a string prop", `${path}.file`);
      for (const field of ["min", "max"] as const) {
        if (
          field in raw &&
          (typeof raw[field] !== "number" || !Number.isFinite(raw[field]))
        )
          add(
            `invalid-${field}`,
            `${field} must be a finite number`,
            `${path}.${field}`,
          );
      }
      if (
        typeof raw.min === "number" &&
        typeof raw.max === "number" &&
        raw.min > raw.max
      )
        add("invalid-range", "min must not exceed max", path);
    }
  }
  return result;
}

/** `schema` and `fields` on a port: bundle-only, and well-formed. */
function bundleDiagnostics(
  raw: Record<string, unknown>,
  type: string,
  section: "inputs" | "outputs",
  path: string,
): Diagnostic[] {
  const result: Diagnostic[] = [];
  const add = (code: string, message: string, at: string) =>
    result.push(diagnostic(code, message, at));
  for (const key of ["schema", "fields"] as const)
    if (key in raw && type !== "bundle")
      add("bundle-metadata", `${key} is only valid on a bundle port`, `${path}.${key}`);
  if (type !== "bundle") return result;
  if ("schema" in raw && (typeof raw.schema !== "string" || !IDENTIFIER.test(raw.schema)))
    add("invalid-schema", "schema must be an identifier", `${path}.schema`);
  if (!("fields" in raw)) return result;
  const declared = raw.fields;
  if (section === "inputs") {
    if (!Array.isArray(declared)) {
      add("invalid-fields", "an input's fields list the field names it reads", `${path}.fields`);
      return result;
    }
    const seen = new Set<string>();
    for (const [index, field] of declared.entries()) {
      if (typeof field !== "string" || !IDENTIFIER.test(field))
        add("invalid-field", `${String(field)} is not a valid field name`, `${path}.fields[${index}]`);
      else if (seen.has(field))
        add("duplicate-field", `${field} is listed twice`, `${path}.fields[${index}]`);
      else seen.add(field);
    }
    return result;
  }
  if (!isRecord(declared)) {
    add("invalid-fields", "an output's fields map each field name to its type", `${path}.fields`);
    return result;
  }
  for (const [field, definition] of Object.entries(declared)) {
    const at = `${path}.fields.${field}`;
    if (!IDENTIFIER.test(field) || RESERVED.has(field))
      add("invalid-field", `${field} is not a valid field name`, at);
    const fieldType = typeof definition === "string"
      ? definition
      : isRecord(definition) ? definition.type : undefined;
    if (isRecord(definition))
      for (const key of Object.keys(definition))
        if (key !== "type" && key !== "description")
          add("unknown-field", `${at}.${key} is not allowed`, `${at}.${key}`);
    if (!validType(fieldType))
      add("invalid-type", `${String(fieldType)} is not a Cascade type`, at);
    else if (fieldType === "texture")
      add("texture-not-portable", "a bundle field cannot hold a texture", at);
  }
  return result;
}
