import type { DefinitionNodeRegistration } from "../types.js";

/**
 * Makes every node here refuse geometry holding a volume, unless it is on the
 * carry list. The list and the check load with the node: this file is in
 * Studio's first paint.
 */
export function gateVolumes(
  registrations: readonly DefinitionNodeRegistration[],
): readonly DefinitionNodeRegistration[] {
  return Object.freeze(registrations.map((registration) => ({
    ...registration,
    loadExecute: async (environment) => {
      const [{ refuseVolumes }, execute] = await Promise.all([
        import("./volumeRefusal.js"),
        registration.loadExecute(environment),
      ]);
      return refuseVolumes(registration, execute);
    },
  } satisfies DefinitionNodeRegistration)));
}
