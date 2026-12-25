import type { CascadeType } from './coreTypes';

export type PortType = 'trigger' | 'param';

/**
 * A port's type. The core vocabulary lives in coreTypes.ts; `number` and
 * `boolean` are kept here as aliases of `float` and `bool` because existing
 * nodes and saved graphs use them, and a rename that breaks every file on disk
 * is not worth the tidiness.
 */
export type DataType = CascadeType | 'number' | 'boolean';

/**
 * A node's own value — not a pin. See Node.param().
 *
 * `promoted` turns it into an input pin so it can be driven from upstream;
 * `visibleWhen` is what lets one parameter depend on another, so a frame picker
 * can appear only once a moment has been chosen rather than sitting there empty.
 */
export interface NodeParameter<T = any> {
  name: string;
  value: T;
  defaultValue: T;
  dataType: DataType;
  promoted: boolean;
  options: ParamOptions;
  /** Public document field used by deterministic definition props. */
  documentField?: 'props';
}

export interface ParamOptions {
  type?: DataType;
  /** Inspector label; defaults to the name. */
  label?: string;
  min?: number;
  max?: number;
  step?: number;
  /** For a choice parameter. */
  choices?: Array<{ value: any; label: string }>;
  /** Renders as a button that fires this action rather than an editable field. */
  action?: string;
  /** Show this parameter only when the predicate holds — dependent parameters. */
  visibleWhen?: (params: Record<string, any>) => boolean;
  /** Refuse promotion for a parameter that could never sensibly be driven. */
  promotable?: boolean;
  /**
   * An expression the parameter starts with, so a node can arrive already
   * moving. Applied once, and only when the document stored nothing for this
   * parameter — see `bindParameterProp`, where the same idempotence rule
   * already protects a value someone set.
   */
  defaultExpression?: string;
}

export type PropControlType = 'number' | 'int' | 'slider' | 'text' | 'textarea' | 'color' | 'image' | 'boolean' | 'select' | 'vector' | 'vec2' | 'vec3' | 'vec4' | 'vec2i' | 'vec3i' | 'vec4i' | 'mat2' | 'mat3' | 'mat4' | 'range' | 'button' | 'folder' | 'group' | 'colorramp';

// ============================================================================
// Node Source System (v0.2)
// ============================================================================

/**
 * File status for project (external) modules
 */
export type FileStatus = 'synced' | 'missing' | 'conflict' | 'modified-external';

/**
 * Code version entry for history tracking
 */
export interface CodeVersion {
  code: string;
  timestamp: string;
  author: 'user' | 'ai';
  prompt?: string;  // Preserved prompt metadata for legacy/agent-authored entries
}

/**
 * Standard library source - read-only, loaded from templates
 */
export interface StdlibSource {
  type: 'stdlib';
  module: string;  // e.g., 'cascade.image.Color'
}

/**
 * Embedded source - stored inline in .cascade file, editable
 */
export interface EmbeddedSource {
  type: 'embedded';
  module: string;  // e.g., 'local.MyCustomNode'
  code: string;
  history: CodeVersion[];
}

/**
 * Project source - stored in external file, editable externally
 */
export interface ProjectSource {
  type: 'project';
  module: string;       // e.g., 'myproject.filters.Blur'
  file: string;         // relative path e.g., './src/filters/Blur.ts'
  cachedCode: string;   // backup copy for when file is missing
  lastSync: string;     // ISO timestamp of last sync
  status: FileStatus;
}

/**
 * Union type for all node sources
 */
export type NodeSource = StdlibSource | EmbeddedSource | ProjectSource;

/**
 * Project package definition - maps an alias to a filesystem path
 */
export interface ProjectPackage {
  path: string;    // relative or absolute path to package root
  alias: string;   // module prefix e.g., 'myproject'
}

/**
 * Embedded module stored in .cascade file
 */
export interface EmbeddedModule {
  code: string;
  history: CodeVersion[];
  created?: string;
  modified?: string;
}

/**
 * External module reference stored in .cascade file
 */
export interface ExternalModule {
  file: string;         // relative path to .ts file
  cachedCode: string;   // backup copy
  lastSync: string;     // ISO timestamp
}

/**
 * Project configuration in .cascade file
 */
export interface ProjectConfig {
  name?: string;
  description?: string;
  author?: string;
  packages: ProjectPackage[];
}

export interface PortOptions {
  type?: DataType;
  min?: number;
  max?: number;
  step?: number;
  values?: any[];
  /** Select choices for a data input, in the same shape as parameter choices. */
  choices?: Array<{ value: any; label: string }>;
  accept?: string[];
  description?: string;
  hidden?: boolean;
  published?: boolean;
  multiline?: boolean;
  /** A vec3 input that also takes these types; its value may then be two long, or a number. */
  alsoAccepts?: readonly string[];
  /** Bundle ports: the schema name, if any (`format`, `signals`). */
  schema?: string;
  /** Bundle outputs: the fields the bundle carries, name to type. */
  bundleFields?: Readonly<Record<string, string | Readonly<{ type: string; description?: string }>>>;
  /** Bundle inputs: the fields this node reads. Declared, the node sees only
   *  these and re-cooks only when one of them changed. */
  fieldSelection?: readonly string[];
}

export interface InputPort<T = any> {
  id: string;
  name: string;
  portType: PortType;
  dataType: DataType;
  value: T;
  defaultValue: T;
  options: PortOptions;
  connections: Connection[];
  variadic?: boolean;  // True if this port belongs to a variadic group
  onChange?: (value: T) => void;
  onTrigger?: (props?: any) => void;
}

export interface OutputPort<T = any> {
  id: string;
  name: string;
  portType: PortType;
  dataType: DataType;
  value: T;
  connections: Connection[];
  options?: PortOptions;
  setValue: (value: T) => void;
  trigger: (props?: any) => void;
}

export interface Connection {
  id: string;
  from: { nodeId: string; portId: string };
  to: { nodeId: string; portId: string };
  type: PortType;
}

// ============================================================================
// Props System
// ============================================================================

export interface Prop<T = any> {
  value: T;

  // Parameters
  params?: {
    min?: number | number[];
    max?: number | number[];
    step?: number;
    options?: Array<T | { value: T; label: string }>;
    accept?: string;  // For file inputs
    locked?: boolean; // For vector inputs
    integer?: boolean; // Explicit integer mode
    small?: boolean; // For button inputs - compact size
    icon?: string; // For button inputs - icon name (see Icon component)
    tooltip?: string; // For button inputs - hover tooltip text
    iconOnly?: boolean; // For button inputs - hide the label, icon only
  };

  // Callbacks - context is the Node instance
  onChange?: (prop: Prop<T>, context: any) => void | Promise<void>;

  // Display
  displayName?: string | null;
  type?: PropControlType;

  // Visibility
  disabled?: boolean | (() => boolean);
  hidden?: boolean | (() => boolean);
  condition?: () => boolean; // Alternative to hidden - shows when true

  // Organization
  folder?: string;
  group?: string;

  /** Set to the parameter's name when this prop is the backing store of a
   *  `param()` declaration — see Node.param(). One binding layer serves both
   *  stores, and this is what tells them apart: a backing prop is hidden from
   *  the props section (the Parameters section renders it) and is not written
   *  to the document twice. */
  fromParameter?: string;

  // Expression support (for path-based parameter references)
  expression?: string;           // TypeScript expression (e.g., "ch('../timer1/value') * 2")
  expressionError?: string;      // Validation error message if expression is invalid
}
