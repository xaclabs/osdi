import '@testing-library/jest-dom/vitest';
import { webcrypto } from 'node:crypto';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

// jsdom may expose a partial crypto object; ensure Web Crypto Ed25519 is available in tests.
if (!globalThis.crypto?.subtle) {
  Object.defineProperty(globalThis, 'crypto', {
    value: webcrypto,
    configurable: true,
  });
}

// Provide a deterministic in-memory localStorage in tests (Node 26's built-in stub warns/fails).
const storageMap = new Map<string, string>();
const memoryStorage: Storage = {
  getItem: (key) => storageMap.get(key) ?? null,
  setItem: (key, value) => {
    storageMap.set(key, String(value));
  },
  removeItem: (key) => {
    storageMap.delete(key);
  },
  clear: () => {
    storageMap.clear();
  },
  key: (index) => Array.from(storageMap.keys())[index] ?? null,
  get length() {
    return storageMap.size;
  },
};
try {
  Object.defineProperty(window, 'localStorage', { value: memoryStorage, configurable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage, configurable: true });
} catch {
  // ignore if non-configurable
}

afterEach(() => {
  cleanup();
  memoryStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
