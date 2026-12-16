/**
 * How the Gallery groups presets. When a published parameter `appliesPresets`
 * and its options carry a `group`, the presets it chooses are shown under
 * those groups in that order (Pulse Volume's Look list); the rest follow
 * ungrouped. Without such a parameter, every preset in declared order.
 */
import type { EditorPreset } from '../../packages/contracts/src/index.js';

export interface GalleryGroup {
  readonly name: string;
  readonly presets: readonly EditorPreset[];
}

type Option = { value?: unknown; group?: unknown };

export function galleryGroups(
  presets: readonly EditorPreset[],
  parameters: readonly { id?: string; appliesPresets?: boolean; options?: readonly unknown[] }[],
): GalleryGroup[] {
  const groups = new Map<string, EditorPreset[]>();
  const placed = new Set<string>();
  for (const parameter of parameters) {
    if (!parameter.appliesPresets || !parameter.id) continue;
    for (const option of (parameter.options ?? []) as Option[]) {
      if (typeof option?.group !== 'string') continue;
      const preset = presets.find(candidate => !placed.has(candidate.id) && candidate.values[parameter.id!] === option.value);
      if (!preset) continue;
      placed.add(preset.id);
      groups.set(option.group, [...(groups.get(option.group) ?? []), preset]);
    }
  }
  const rest = presets.filter(preset => !placed.has(preset.id));
  const named = [...groups].map(([name, list]) => ({ name, presets: list }));
  return rest.length ? [...named, { name: named.length ? 'More' : '', presets: rest }] : named;
}
