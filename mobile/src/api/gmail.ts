import { apiBaseUrl, isBackendConfigured } from '@/api/backend';
import type { GmailStatus } from '@/types/db';

export interface GmailSyncResult {
  status: string;
  scanned?: number;
  ingested: number;
  proposals: number;
  history_id?: string | null;
}

async function parseError(resp: Response, fallback: string): Promise<Error> {
  try {
    const body = (await resp.json()) as { error?: { message?: string } };
    if (body?.error?.message) {
      return new Error(body.error.message);
    }
  } catch {
    // ignore parse failure
  }
  return new Error(`${fallback} (${resp.status})`);
}

export async function fetchGmailStatus(accessToken: string): Promise<GmailStatus> {
  if (!isBackendConfigured) {
    return { connected: false, status: 'not_connected' };
  }
  const resp = await fetch(`${apiBaseUrl}/v1/gmail/status`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!resp.ok) {
    throw await parseError(resp, 'Failed to fetch Gmail status');
  }
  return (await resp.json()) as GmailStatus;
}

export async function triggerGmailSync(accessToken: string): Promise<GmailSyncResult> {
  if (!isBackendConfigured) {
    throw new Error('Backend URL not configured');
  }
  const resp = await fetch(`${apiBaseUrl}/v1/gmail/sync`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
  });
  if (!resp.ok) {
    throw await parseError(resp, 'Gmail sync failed');
  }
  return (await resp.json()) as GmailSyncResult;
}
