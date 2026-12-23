/// <reference types="jest" />

jest.mock('expo/fetch', () => ({ fetch: jest.fn() }));
jest.mock('@/api/backend', () => ({ apiBaseUrl: 'http://localhost', isBackendConfigured: true }));

import { fetch as streamFetch } from 'expo/fetch';
import { streamChatMessage } from '@/api/chat';

const message = { client_msg_id: '1', content: 'hello' };

function mockStream(parts: string[]) {
  (streamFetch as jest.Mock).mockResolvedValue(new Response(new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(new TextEncoder().encode(part));
      controller.close();
    },
  })));
}

it('keeps partial frames across reads and recognizes completion', async () => {
  mockStream(['event: token\r\ndata: {"te', 'xt":"Hello"}\r\n\r', '\nevent: done\ndata: {}']);
  const onToken = jest.fn();
  const onDone = jest.fn();
  await streamChatMessage('test', message, { onToken, onDone });
  expect(onToken).toHaveBeenCalledWith('Hello');
  expect(onDone).toHaveBeenCalledTimes(1);
});

it('does not acknowledge an interrupted response', async () => {
  mockStream(['event: token\ndata: {"text":"Hello"}\n\n']);
  await expect(streamChatMessage('test', message, {})).rejects.toThrow('interrupted');
});
