/// <reference types="jest" />

jest.mock('@react-native-async-storage/async-storage', () => {
  const data = new Map<string, string>();
  return {
    async setItem(key: string, value: string) { data.set(key, value); },
    async getItem(key: string) { return data.get(key) ?? null; },
    async removeItem(key: string) { data.delete(key); },
  };
});

import { loadOutbox, OutboxMessage, updateOutbox } from '@/lib/chatOutbox';

const draft: OutboxMessage = {
  client_msg_id: '1', content: 'My notes', persona: 'mentor', pinned_project_id: 'abc',
  created_at: '2026-12-23T12:00:00Z', status: 'queued',
};

it('preserves the project and isolates queued messages across account switches', async () => {
  await updateOutbox('A', '1', draft);
  expect(await loadOutbox('A')).toEqual([draft]);
  expect(await loadOutbox('B')).toEqual([]);
});

it('serializes overlapping delivery and enqueue, keeping a single copy', async () => {
  const next = { ...draft, client_msg_id: '2' };
  await updateOutbox('C', '1', draft);
  await Promise.all([
    updateOutbox('C', '1'), updateOutbox('C', '2', next), updateOutbox('C', '2', next),
  ]);
  expect(await loadOutbox('C')).toEqual([next]);
});
