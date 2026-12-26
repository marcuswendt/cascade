import type { DefinitionNodeRegistration } from "../types.js";

/**
 * Makes every node here refuse geometry holding a volume or packed copies,
 * unless it is on that kind's carry list. The lists and the check load with the
 * node: this file is in Studio's first paint.
 */
export function gateKinds(
  registrations: readonly DefinitionNodeRegistration[],
): readonly DefinitionNodeRegistration[] {
  return Object.freeze(registrations.map((registration) => ({
    ...registration,
    loadExecute: async (environment) => {
      const [{ refuseKinds }, execute] = await Promise.all([
        import("./kindRefusal.js"),
        registration.loadExecute(environment),
      ]);
      return refuseKinds(registration, execute);
    },
  } satisfies DefinitionNodeRegistration)));
}
