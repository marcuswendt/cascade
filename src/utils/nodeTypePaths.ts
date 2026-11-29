/**
 * Node type names and package paths, plus the class registries they read: a
 * leaf with no Node or Graph import, so Node.ts can resolve its own type
 * without importing nodeTypeUtils.ts (which types the registries with Node).
 * nodeTypeUtils re-exports everything here and owns the typed register/get.
 */

/** Library id -> node classes by short type. Typed by nodeTypeUtils, which is the only writer. */
export const nodeClassRegistries: Map<string, Readonly<Record<string, unknown>>> = new Map();

/**
 * Convert a short type name to a full package path
 * e.g., "Color" -> "cascade.image.Color", "Timer" -> "cascade.core.Timer"
 */
export function typeToPackagePath(type: string): string {
  // Check if it's already a package path
  if (type.includes('.')) {
    return type;
  }

  // Find which library contains this node type by checking registries
  for (const [libraryId, classes] of nodeClassRegistries) {
    if (type in classes) {
      return `cascade.${libraryId}.${type}`;
    }
  }

  // If not found in any library, assume it's a custom node
  // Return as-is (custom nodes don't have package paths)
  return type;
}

/**
 * Convert a full package path to a short type name
 * e.g., "cascade.image.Color" -> "Color", "cascade.core.Timer" -> "Timer"
 */
export function packagePathToType(packagePath: string): string {
  // If it doesn't contain dots, it's already a short type
  if (!packagePath.includes('.')) {
    return packagePath;
  }

  // Extract the last part after the last dot
  const parts = packagePath.split('.');
  return parts[parts.length - 1];
}

/**
 * Check if a node type is from a standard library (has a package path)
 */
export function isStandardLibraryNode(type: string): boolean {
  return type.includes('.') && type.startsWith('cascade.');
}

/**
 * Get the library ID from a package path
 * e.g., "cascade.image.Color" -> "image"
 */
export function getLibraryIdFromType(type: string): string | null {
  if (!type.includes('.')) {
    return null;
  }

  const parts = type.split('.');
  if (parts.length >= 2 && parts[0] === 'cascade') {
    return parts[1];
  }

  return null;
}
