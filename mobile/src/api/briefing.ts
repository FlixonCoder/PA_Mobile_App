import { apiBaseUrl, isBackendConfigured } from '@/api/backend';

export type BriefingKind = 'morning' | 'evening' | 'weekly';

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

export async function generateBriefing(
  accessToken: string,
  kind: BriefingKind,
  force = true,
): Promise<{ status: string; message_id?: string }> {
  if (!isBackendConfigured) {
    throw new Error('Backend URL not configured');
  }
  const resp = await fetch(`${apiBaseUrl}/v1/briefing/generate`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ kind, force }),
  });
  if (!resp.ok) {
    throw await parseError(resp, 'Briefing generation failed');
  }
  return (await resp.json()) as { status: string; message_id?: string };
}

export async function sendReminderAction(
  accessToken: string,
  payload: {
    target_type: 'task' | 'event';
    target_id: string;
    action: 'snooze' | 'complete';
    snooze_minutes?: number;
  },
): Promise<{ status: string }> {
  if (!isBackendConfigured) {
    throw new Error('Backend URL not configured');
  }
  const resp = await fetch(`${apiBaseUrl}/v1/reminders/action`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  if (!resp.ok) {
    throw await parseError(resp, 'Reminder action failed');
  }
  return (await resp.json()) as { status: string };
}
