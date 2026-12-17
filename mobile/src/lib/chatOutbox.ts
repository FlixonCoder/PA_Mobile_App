/**
 * Persistent chat outbox for cold-start / offline retries (CHAT-02, CHAT-04).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

import type { PersonaName } from '@/types/db';

const OUTBOX_KEY = 'pilot.chat_outbox.v1';

export interface OutboxMessage {
  client_msg_id: string;
  content: string;
  persona: PersonaName;
  created_at: string;
  status: 'queued' | 'sending' | 'failed';
}

export async function loadOutbox(): Promise<OutboxMessage[]> {
  try {
    const raw = await AsyncStorage.getItem(OUTBOX_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as OutboxMessage[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function saveOutbox(items: OutboxMessage[]): Promise<void> {
  if (items.length === 0) {
    await AsyncStorage.removeItem(OUTBOX_KEY);
  } else {
    await AsyncStorage.setItem(OUTBOX_KEY, JSON.stringify(items));
  }
}

export async function enqueueOutboxMessage(item: OutboxMessage): Promise<OutboxMessage[]> {
  const current = await loadOutbox();
  if (current.some((m) => m.client_msg_id === item.client_msg_id)) {
    return current;
  }
  const next = [...current, item];
  await saveOutbox(next);
  return next;
}

export async function removeOutboxMessage(clientMsgId: string): Promise<OutboxMessage[]> {
  const current = await loadOutbox();
  const next = current.filter((m) => m.client_msg_id !== clientMsgId);
  await saveOutbox(next);
  return next;
}
