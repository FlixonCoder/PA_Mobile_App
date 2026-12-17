import { apiBaseUrl, isBackendConfigured } from '@/api/backend';

export interface ExportDataResponse {
  schema_version: string;
  exported_at: string;
  user_id: string;
  data: Record<string, unknown[]>;
  counts: Record<string, number>;
}

export interface DeleteDataResponse {
  deleted: boolean;
  counts: Record<string, number>;
}

export const DELETE_CONFIRMATION_PHRASE = 'DELETE ALL MY DATA';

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

export async function exportUserData(accessToken: string): Promise<ExportDataResponse> {
  if (!isBackendConfigured) {
    throw new Error('Backend URL not configured');
  }
  const resp = await fetch(`${apiBaseUrl}/v1/export`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
  });
  if (!resp.ok) {
    throw await parseError(resp, 'Data export failed');
  }
  return (await resp.json()) as ExportDataResponse;
}

export async function deleteAllUserData(
  accessToken: string,
  confirmation: string,
): Promise<DeleteDataResponse> {
  if (!isBackendConfigured) {
    throw new Error('Backend URL not configured');
  }
  const resp = await fetch(`${apiBaseUrl}/v1/account/delete-data`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ confirmation }),
  });
  if (!resp.ok) {
    throw await parseError(resp, 'Data deletion failed');
  }
  return (await resp.json()) as DeleteDataResponse;
}
