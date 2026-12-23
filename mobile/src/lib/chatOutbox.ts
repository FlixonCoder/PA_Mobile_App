import AsyncStorage from '@react-native-async-storage/async-storage';

import type { PersonaName } from '@/types/db';

export interface OutboxMessage {
  client_msg_id: string;
  content: string;
  persona: PersonaName;
  pinned_project_id: string | null;
  created_at: string;
  status: 'queued' | 'sending' | 'failed';
}

const key = (owner: string) => 'tabs.outbox.v2.' + owner;
let pending: Promise<void> = Promise.resolve();

export async function loadOutbox(owner: string): Promise<OutboxMessage[]> {
  const raw = await AsyncStorage.getItem(key(owner));
  if (!raw) return [];
  const items: OutboxMessage[] = JSON.parse(raw);
  return items.map(item => item.status === 'sending' ? { ...item, status: 'failed' } : item);
}

// Serialize read-modify-write across a send finishing and another draft being queued.
export function updateOutbox(owner: string, id: string, item?: OutboxMessage) {
  const result = pending.then(async () => {
    const current = await loadOutbox(owner);
    const next = current.filter(m => m.client_msg_id !== id);
    if (item) next.push(item);
    if (next.length) await AsyncStorage.setItem(key(owner), JSON.stringify(next));
    else await AsyncStorage.removeItem(key(owner));
    return next;
  });
  pending = result.then(() => {}, () => {});
  return result;
}
