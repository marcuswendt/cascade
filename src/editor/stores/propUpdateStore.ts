import { writable } from 'svelte/store';

// Store to track prop updates for reactivity
// Maps nodeId -> update counter
export const propUpdateCounters = writable<Map<string, number>>(new Map());

export function incrementPropUpdateCounter(nodeId: string) {
  propUpdateCounters.update(counters => {
    const newCounters = new Map(counters);
    newCounters.set(nodeId, (newCounters.get(nodeId) || 0) + 1);
    return newCounters;
  });
}
