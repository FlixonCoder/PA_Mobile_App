/**
 * Query cache persistence for offline reads + queued task mutations (P1-13, TASK-11).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { QueryClient } from '@tanstack/react-query';

const CACHE_KEY = 'pilot.query_cache.v1';
const MUTATION_QUEUE_KEY = 'pilot.offline_mutations.v1';
const PERSISTABLE_PREFIXES = new Set(['profile', 'tasks', 'events', 'projects', 'project_blocks']);

interface PersistedEntry {
  queryKey: readonly unknown[];
  data: unknown;
  updatedAt: number;
}

export interface OfflineMutation {
  id: string;
  table: 'tasks' | 'events';
  op: 'insert' | 'update';
  rowId?: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export async function hydrateQueryCache(queryClient: QueryClient): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(CACHE_KEY);
    if (!raw) return;
    const entries = JSON.parse(raw) as PersistedEntry[];
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      if (Array.isArray(entry.queryKey) && entry.data !== undefined) {
        queryClient.setQueryData(entry.queryKey, entry.data, {
          updatedAt: entry.updatedAt,
        });
      }
    }
  } catch {
    // Ignore corrupt cache and let live Supabase queries repopulate
  }
}

export async function persistQueryCache(queryClient: QueryClient): Promise<void> {
  try {
    const allQueries = queryClient.getQueryCache().getAll();
    const entries: PersistedEntry[] = [];
    for (const query of allQueries) {
      const rootKey = query.queryKey[0];
      if (
        typeof rootKey === 'string' &&
        PERSISTABLE_PREFIXES.has(rootKey) &&
        query.state.status === 'success' &&
        query.state.data !== undefined
      ) {
        entries.push({
          queryKey: query.queryKey,
          data: query.state.data,
          updatedAt: query.state.dataUpdatedAt,
        });
      }
    }
    await AsyncStorage.setItem(CACHE_KEY, JSON.stringify(entries));
  } catch {
    // Non-fatal
  }
}

export async function clearPersistedQueryCache(): Promise<void> {
  try {
    await AsyncStorage.removeItem(CACHE_KEY);
  } catch {
    // Non-fatal
  }
}

export async function getOfflineMutations(): Promise<OfflineMutation[]> {
  try {
    const raw = await AsyncStorage.getItem(MUTATION_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as OfflineMutation[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function enqueueOfflineMutation(mutation: OfflineMutation): Promise<void> {
  const existing = await getOfflineMutations();
  existing.push(mutation);
  await AsyncStorage.setItem(MUTATION_QUEUE_KEY, JSON.stringify(existing));
}

export async function setOfflineMutations(items: OfflineMutation[]): Promise<void> {
  if (items.length === 0) {
    await AsyncStorage.removeItem(MUTATION_QUEUE_KEY);
  } else {
    await AsyncStorage.setItem(MUTATION_QUEUE_KEY, JSON.stringify(items));
  }
}

export function isLikelyNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  return (
    msg.includes('network') ||
    msg.includes('failed to fetch') ||
    msg.includes('fetch failed') ||
    msg.includes('timeout') ||
    msg.includes('offline')
  );
}
