import { fetch as streamFetch } from 'expo/fetch';

import { apiBaseUrl, isBackendConfigured } from '@/api/backend';
import type { AppInfo } from '@/lib/appState';
import type {
  ActionCardData, DeviceCardData, NewsCardData, PersonaName, SourcesCardData, UndoCardData,
} from '@/types/db';

export interface StreamMetaEvent {
  message_id: string;
  persona: PersonaName;
  tier: string;
  model: string;
  degraded?: boolean;
}

export interface StreamDoneEvent {
  message_id: string;
  model?: string;
  tier?: string;
  degraded?: boolean;
  tokens_in?: number | null;
  tokens_out?: number | null;
  cached_tokens?: number | null;
}

export interface StreamErrorEvent {
  code: string;
  message: string;
  retry_after?: number;
}

export interface StreamHandlers {
  onMeta?: (meta: StreamMetaEvent) => void;
  onToken?: (text: string) => void;
  onAction?: (action: ActionCardData) => void;
  onCard?: (card: SourcesCardData | NewsCardData | DeviceCardData | UndoCardData) => void;
  onDone?: (done: StreamDoneEvent) => void;
  onError?: (err: StreamErrorEvent) => void;
}

export interface UsageKeyModelInfo {
  model: string;
  tpm_limit: number;
  tpm_remaining: number;
  rpd_limit: number | null;
  rpd_remaining: number | null;
  errors_429: number;
  breaker: string;
  last_error: string | null;
}

export interface UsageKeySlot {
  key_label: string;
  enabled: boolean;
  auth_rejected: boolean;
  models: UsageKeyModelInfo[];
}

export interface UsageSummary {
  today_tokens_in: number;
  today_tokens_out: number;
  today_cached_tokens: number;
  by_tier: Record<string, { calls: number; tokens_in: number; tokens_out: number; errors: number }>;
  by_key: Record<string, { calls: number; tokens_in: number; tokens_out: number; errors: number }>;
  pool_remaining_pct: number;
  warning_80pct: boolean;
  pool: UsageKeySlot[];
}

function dispatchSseBlock(rawBlock: string, handlers: StreamHandlers): void {
  const lines = rawBlock.split(/\r?\n/);
  let eventName = 'message';
  const dataLines: string[] = [];

  for (const line of lines) {
    if (line.startsWith('event:')) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trim());
    }
  }
  if (dataLines.length === 0) return;
  const payloadStr = dataLines.join('\n');

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(payloadStr) as Record<string, unknown>;
  } catch {
    return;
  }

  if (eventName === 'meta') {
    handlers.onMeta?.(parsed as unknown as StreamMetaEvent);
  } else if (eventName === 'token') {
    if (typeof parsed.text === 'string') {
      handlers.onToken?.(parsed.text);
    }
  } else if (eventName === 'action') {
    handlers.onAction?.(parsed as unknown as ActionCardData);
  } else if (eventName === 'card') {
    handlers.onCard?.(parsed as unknown as SourcesCardData | NewsCardData | DeviceCardData | UndoCardData);
  } else if (eventName === 'done') {
    handlers.onDone?.(parsed as unknown as StreamDoneEvent);
  } else if (eventName === 'error') {
    handlers.onError?.(parsed as unknown as StreamErrorEvent);
  }
}

export async function postSyncOpen(accessToken: string): Promise<void> {
  if (!isBackendConfigured) return;
  await fetch(`${apiBaseUrl}/v1/sync/open`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}

export async function streamChatMessage(
  accessToken: string,
  body: {
    client_msg_id: string;
    content: string;
    persona?: PersonaName;
    pinned_project_id?: string | null;
    app?: AppInfo;
  },
  handlers: StreamHandlers,
  signal?: AbortSignal,
): Promise<void> {
  if (!isBackendConfigured) {
    throw new Error('EXPO_PUBLIC_API_BASE_URL is not configured');
  }

  const resp = await streamFetch(`${apiBaseUrl}/v1/chat/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(body),
    signal,
  });

  if (!resp.ok) {
    let errMessage = `Chat request failed (${resp.status})`;
    try {
      const json = (await resp.json()) as { error?: { message?: string } };
      if (json.error?.message) errMessage = json.error.message;
    } catch {
      // ignore
    }
    throw new Error(errMessage);
  }

  let ended = false;
  const events: StreamHandlers = {
    ...handlers,
    onDone: (data) => { ended = true; handlers.onDone?.(data); },
    onError: (error) => { ended = true; handlers.onError?.(error); },
  };
  const reader = resp.body?.getReader();
  if (reader) {
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sepIdx: number;
      while ((sepIdx = buffer.search(/\r?\n\r?\n/)) !== -1) {
        const block = buffer.slice(0, sepIdx);
        const match = buffer.slice(sepIdx).match(/^\r?\n\r?\n/);
        buffer = buffer.slice(sepIdx + (match ? match[0].length : 2));
        dispatchSseBlock(block, events);
      }
    }
    if (buffer.trim()) {
      dispatchSseBlock(buffer, events);
    }
    if (!ended) throw new Error("Reply interrupted. Retry to reconnect.");
    return;
  }

  // Fallback for runtimes without ReadableStream.getReader()
  const fullText = await resp.text();
  for (const block of fullText.split(/\r?\n\r?\n/)) {
    if (block.trim()) dispatchSseBlock(block, events);
  }
  if (!ended) throw new Error("Reply interrupted. Retry to reconnect.");
}

export async function stopChatGeneration(accessToken: string): Promise<void> {
  if (!isBackendConfigured) return;
  await fetch(`${apiBaseUrl}/v1/chat/stop`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}

export async function updatePersona(
  accessToken: string,
  persona: PersonaName,
): Promise<{ active_persona: PersonaName; label: string }> {
  if (!isBackendConfigured) {
    throw new Error('EXPO_PUBLIC_API_BASE_URL is not configured');
  }
  const resp = await fetch(`${apiBaseUrl}/v1/chat/persona`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ persona }),
  });
  if (!resp.ok) {
    throw new Error(`Persona switch failed (${resp.status})`);
  }
  return (await resp.json()) as { active_persona: PersonaName; label: string };
}

export async function fetchUsage(accessToken: string): Promise<UsageSummary> {
  if (!isBackendConfigured) {
    throw new Error('EXPO_PUBLIC_API_BASE_URL is not configured');
  }
  const resp = await fetch(`${apiBaseUrl}/v1/usage`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!resp.ok) {
    throw new Error(`Usage fetch failed (${resp.status})`);
  }
  return (await resp.json()) as UsageSummary;
}

export async function confirmAction(
  accessToken: string,
  actionId: string,
  args?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const resp = await fetch(`${apiBaseUrl}/v1/actions/${actionId}/confirm`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(args ? { args } : {}),
  });
  if (!resp.ok) {
    const body = (await resp.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(body.error?.message || `Confirm failed (${resp.status})`);
  }
  return (await resp.json()) as Record<string, unknown>;
}

export async function rejectAction(
  accessToken: string,
  actionId: string,
): Promise<Record<string, unknown>> {
  const resp = await fetch(`${apiBaseUrl}/v1/actions/${actionId}/reject`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!resp.ok) {
    throw new Error(`Reject failed (${resp.status})`);
  }
  return (await resp.json()) as Record<string, unknown>;
}

export async function undoAction(
  accessToken: string,
  actionId: string,
): Promise<Record<string, unknown>> {
  const resp = await fetch(`${apiBaseUrl}/v1/actions/${actionId}/undo`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!resp.ok) {
    throw new Error(`Undo failed (${resp.status})`);
  }
  return (await resp.json()) as Record<string, unknown>;
}

export interface MemorySearchItem {
  id: string;
  source_type: string;
  source_id: string;
  content: string;
  occurred_at: string;
  score: number;
}

export async function searchMemory(
  accessToken: string,
  query: string,
): Promise<{ snippets: string[]; items: MemorySearchItem[] }> {
  const resp = await fetch(`${apiBaseUrl}/v1/memory/search`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query }),
  });
  if (!resp.ok) {
    throw new Error(`Memory search failed (${resp.status})`);
  }
  return (await resp.json()) as { snippets: string[]; items: MemorySearchItem[] };
}
