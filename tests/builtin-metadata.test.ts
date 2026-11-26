/**
 * The library contract: every built-in node says what it is.
 *
 * `cascade help node` and MCP `node_help` are how an agent decides whether a
 * node exists before it reaches for Python. That only works while every node
 * carries a description, a category and a description on each prop. Commons
 * nodes follow the same shape (see AGENTS.md, "Node metadata").
 */
import { describe, expect, it } from 'vitest';

import { NODE_CATEGORIES } from '@cascade/contracts';
import { builtinNodeRegistrations } from '../packages/runtime/src/builtins/index.js';

const definitions = builtinNodeRegistrations.map((registration) => ({
  id: registration.moduleId,
  definition: registration.definition,
}));

describe('built-in node metadata', () => {
  it('lists the built-ins', () => {
    expect(definitions.length).toBeGreaterThan(50);
  });

  it('gives every built-in a description of at least a few words', () => {
    const bad = definitions
      .filter(({ definition }) => (definition.description ?? '').trim().split(/\s+/).length < 3)
      .map(({ id }) => id);
    expect(bad).toEqual([]);
  });

  it('gives every built-in a category from NODE_CATEGORIES', () => {
    const bad = definitions
      .filter(({ definition }) => !(NODE_CATEGORIES as readonly unknown[]).includes(definition.category))
      .map(({ id }) => id);
    expect(bad).toEqual([]);
  });

  it('keeps built-ins out of the project category', () => {
    const bad = definitions.filter(({ definition }) => definition.category === 'project').map(({ id }) => id);
    expect(bad).toEqual([]);
  });

  it('gives every prop a description', () => {
    const bad: string[] = [];
    for (const { id, definition } of definitions) {
      for (const [name, prop] of Object.entries(definition.props ?? {})) {
        if (!(prop as { description?: string }).description?.trim()) bad.push(`${id}.${name}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('writes tags in lower case, one idea each', () => {
    const bad = definitions
      .filter(({ definition }) => (definition.tags ?? []).some((tag) => tag !== tag.toLowerCase().trim()))
      .map(({ id }) => id);
    expect(bad).toEqual([]);
  });
});
