import type { DefinitionNodeRegistration } from "../../types.js";
import { gateVolumes } from "../volumeGate.js";
import {
  fieldForceDefinition,
  noiseForceDefinition,
  separateDefinition,
  simulateDefinition,
  solverDefinition,
  sourceDefinition,
  trailDefinition,
} from "./definitions.js";

const simulateRegistration = {
  kind: "definition-v1",
  moduleId: "cascade.pop.Simulate",
  definition: simulateDefinition,
  loadExecute: async () => (await import("./executes.js")).executeSimulate,
} satisfies DefinitionNodeRegistration<typeof simulateDefinition>;

const sourceRegistration = {
  kind: "definition-v1",
  moduleId: "cascade.pop.Source",
  definition: sourceDefinition,
  loadExecute: async () => (await import("./executes.js")).executeSource,
} satisfies DefinitionNodeRegistration<typeof sourceDefinition>;

export const solverRegistration = {
  kind: "definition-v1",
  moduleId: "cascade.pop.Solver",
  definition: solverDefinition,
  loadExecute: async () => (await import("./executes.js")).executeSolver,
} satisfies DefinitionNodeRegistration<typeof solverDefinition>;

export const noiseForceRegistration = {
  kind: "definition-v1",
  moduleId: "cascade.pop.NoiseForce",
  definition: noiseForceDefinition,
  loadExecute: async () => (await import("./executes.js")).executeNoiseForce,
} satisfies DefinitionNodeRegistration<typeof noiseForceDefinition>;

export const separateRegistration = {
  kind: "definition-v1",
  moduleId: "cascade.pop.Separate",
  definition: separateDefinition,
  loadExecute: async () => (await import("./executes.js")).executeSeparate,
} satisfies DefinitionNodeRegistration<typeof separateDefinition>;

const fieldForceRegistration = {
  kind: "definition-v1",
  moduleId: "cascade.pop.FieldForce",
  definition: fieldForceDefinition,
  loadExecute: async () => (await import("./executes.js")).executeFieldForce,
} satisfies DefinitionNodeRegistration<typeof fieldForceDefinition>;

const trailRegistration = {
  kind: "definition-v1",
  moduleId: "cascade.pop.Trail",
  definition: trailDefinition,
  loadExecute: async () => (await import("./executes.js")).executeTrail,
} satisfies DefinitionNodeRegistration<typeof trailDefinition>;

export const popNodeRegistrations: readonly DefinitionNodeRegistration[] = gateVolumes([
  simulateRegistration,
  sourceRegistration,
  solverRegistration,
  noiseForceRegistration,
  separateRegistration,
  fieldForceRegistration,
  trailRegistration,
]);
