/**
 * Encrypted SecureStore adapter for Supabase Auth sessions (P0-5, AUTH-02).
 * Android Keystore / expo-secure-store caps individual entries at ~2048 bytes,
 * so larger session JSON payloads are transparently split into chunked keys.
 */
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import { desktop } from '@/lib/desktop';

export interface KeyValueStore {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
}

const CHUNK_SIZE = 1800;
const CHUNK_COUNT_SUFFIX = '.__chunks';
const CHUNK_ITEM_PREFIX = '.__c_';

const memoryFallback = new Map<string, string>();

const isWebLocalStorageAvailable = (): boolean =>
  Platform.OS === 'web' &&
  typeof window !== 'undefined' &&
  typeof window.localStorage !== 'undefined';

const defaultStore: KeyValueStore = {
  async getItemAsync(key: string): Promise<string | null> {
    if (desktop) return desktop.secureGet(key); // Encrypted with your Windows account.
    if (isWebLocalStorageAvailable()) {
      return window.localStorage.getItem(key);
    }
    try {
      return await SecureStore.getItemAsync(key);
    } catch {
      return memoryFallback.get(key) ?? null;
    }
  },
  async setItemAsync(key: string, value: string): Promise<void> {
    if (desktop) return desktop.secureSet(key, value);
    if (isWebLocalStorageAvailable()) {
      window.localStorage.setItem(key, value);
      return;
    }
    try {
      await SecureStore.setItemAsync(key, value);
    } catch {
      memoryFallback.set(key, value);
    }
  },
  async deleteItemAsync(key: string): Promise<void> {
    if (desktop) return desktop.secureSet(key, null);
    if (isWebLocalStorageAvailable()) {
      window.localStorage.removeItem(key);
      return;
    }
    try {
      await SecureStore.deleteItemAsync(key);
    } catch {
      memoryFallback.delete(key);
    }
  },
};

export function createChunkedSecureStorage(store: KeyValueStore = defaultStore) {
  async function clearChunks(key: string, count: number): Promise<void> {
    const deletes: Promise<void>[] = [store.deleteItemAsync(`${key}${CHUNK_COUNT_SUFFIX}`)];
    for (let i = 0; i < count; i += 1) {
      deletes.push(store.deleteItemAsync(`${key}${CHUNK_ITEM_PREFIX}${i}`));
    }
    await Promise.all(deletes);
  }

  return {
    async getItem(key: string): Promise<string | null> {
      const countRaw = await store.getItemAsync(`${key}${CHUNK_COUNT_SUFFIX}`);
      if (countRaw !== null) {
        const count = Number.parseInt(countRaw, 10);
        if (!Number.isFinite(count) || count <= 0) {
          return null;
        }
        const parts = await Promise.all(
          Array.from({ length: count }, (_, i) =>
            store.getItemAsync(`${key}${CHUNK_ITEM_PREFIX}${i}`),
          ),
        );
        if (parts.some((p) => p === null)) {
          return null;
        }
        return parts.join('');
      }
      return store.getItemAsync(key);
    },

    async setItem(key: string, value: string): Promise<void> {
      const prevCountRaw = await store.getItemAsync(`${key}${CHUNK_COUNT_SUFFIX}`);
      const prevCount = prevCountRaw !== null ? Number.parseInt(prevCountRaw, 10) : 0;

      if (value.length <= CHUNK_SIZE) {
        if (prevCount > 0) {
          await clearChunks(key, prevCount);
        }
        await store.setItemAsync(key, value);
        return;
      }

      const chunks: string[] = [];
      for (let offset = 0; offset < value.length; offset += CHUNK_SIZE) {
        chunks.push(value.slice(offset, offset + CHUNK_SIZE));
      }

      await store.deleteItemAsync(key);
      await Promise.all(
        chunks.map((chunk, i) => store.setItemAsync(`${key}${CHUNK_ITEM_PREFIX}${i}`, chunk)),
      );
      await store.setItemAsync(`${key}${CHUNK_COUNT_SUFFIX}`, String(chunks.length));

      if (prevCount > chunks.length) {
        const stale: Promise<void>[] = [];
        for (let i = chunks.length; i < prevCount; i += 1) {
          stale.push(store.deleteItemAsync(`${key}${CHUNK_ITEM_PREFIX}${i}`));
        }
        await Promise.all(stale);
      }
    },

    async removeItem(key: string): Promise<void> {
      const prevCountRaw = await store.getItemAsync(`${key}${CHUNK_COUNT_SUFFIX}`);
      const prevCount = prevCountRaw !== null ? Number.parseInt(prevCountRaw, 10) : 0;
      await store.deleteItemAsync(key);
      if (prevCount > 0) {
        await clearChunks(key, prevCount);
      }
    },
  };
}

export const secureStorage = createChunkedSecureStorage();
