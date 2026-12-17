/**
 * Vitest Global Setup
 * Configures mocks and test utilities for all test files
 */

import { vi } from 'vitest';
import { REPO_LOCATING_GIT_ENV } from '../server/src/git';

// Run from a git hook (the pre-push gate runs verify), GIT_DIR names Cascade's
// own repo, and any git a test spawns in a temp project would write there.
for (const name of REPO_LOCATING_GIT_ENV) delete process.env[name];

// Mock localStorage for tests that use stores with persistence
const localStorageMock = {
  store: {} as Record<string, string>,
  getItem: vi.fn((key: string) => localStorageMock.store[key] ?? null),
  setItem: vi.fn((key: string, value: string) => {
    localStorageMock.store[key] = value;
  }),
  removeItem: vi.fn((key: string) => {
    delete localStorageMock.store[key];
  }),
  clear: vi.fn(() => {
    localStorageMock.store = {};
  }),
  get length() {
    return Object.keys(localStorageMock.store).length;
  },
  key: vi.fn((index: number) => Object.keys(localStorageMock.store)[index] ?? null),
};

// Only stub localStorage if not already available (node environment)
if (typeof globalThis.localStorage === 'undefined') {
  vi.stubGlobal('localStorage', localStorageMock);
}

// Reset localStorage mock between tests
beforeEach(() => {
  localStorageMock.store = {};
  localStorageMock.getItem.mockClear();
  localStorageMock.setItem.mockClear();
  localStorageMock.removeItem.mockClear();
  localStorageMock.clear.mockClear();
});

// Export for tests that need direct access
export { localStorageMock };
