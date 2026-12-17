/// <reference types="jest" />

jest.mock('react-native', () => ({
  Platform: { OS: 'android' },
}));

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));

import { createChunkedSecureStorage, KeyValueStore } from '@/lib/secureStorage';

function createInMemoryStore(maxBytes = 2048): KeyValueStore & { keys(): string[] } {
  const data = new Map<string, string>();
  return {
    keys: () => Array.from(data.keys()),
    async getItemAsync(key: string): Promise<string | null> {
      return data.get(key) ?? null;
    },
    async setItemAsync(key: string, value: string): Promise<void> {
      if (value.length > maxBytes) {
        throw new Error(`Value for ${key} exceeds ${maxBytes} byte SecureStore limit`);
      }
      data.set(key, value);
    },
    async deleteItemAsync(key: string): Promise<void> {
      data.delete(key);
    },
  };
}

describe('createChunkedSecureStorage', () => {
  it('stores, reads, and removes small values directly', async () => {
    const raw = createInMemoryStore();
    const storage = createChunkedSecureStorage(raw);

    await storage.setItem('small-key', 'hello-pilot');
    expect(await storage.getItem('small-key')).toBe('hello-pilot');
    expect(raw.keys()).toEqual(['small-key']);

    await storage.removeItem('small-key');
    expect(await storage.getItem('small-key')).toBeNull();
    expect(raw.keys()).toEqual([]);
  });

  it('chunks payloads > 1800 bytes and cleans up trailing chunks on shrink or delete', async () => {
    const raw = createInMemoryStore(2048);
    const storage = createChunkedSecureStorage(raw);

    const largeSession = JSON.stringify({
      access_token: 'a'.repeat(2600),
      refresh_token: 'r'.repeat(2600),
      user: { id: 'user-123', email: 'owner@example.com' },
    });
    expect(largeSession.length).toBeGreaterThan(5000);

    await storage.setItem('sb-auth-token', largeSession);
    expect(raw.keys().length).toBeGreaterThan(3);
    expect(await storage.getItem('sb-auth-token')).toBe(largeSession);

    // Overwrite with smaller chunked payload -> stale chunk keys removed
    const mediumSession = 'm'.repeat(2200);
    await storage.setItem('sb-auth-token', mediumSession);
    expect(await storage.getItem('sb-auth-token')).toBe(mediumSession);
    expect(raw.keys().sort()).toEqual([
      'sb-auth-token.__c_0',
      'sb-auth-token.__c_1',
      'sb-auth-token.__chunks',
    ]);

    // Remove deletes all chunk keys
    await storage.removeItem('sb-auth-token');
    expect(await storage.getItem('sb-auth-token')).toBeNull();
    expect(raw.keys()).toEqual([]);
  });
});
