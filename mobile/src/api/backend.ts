/**
 * Backend FastAPI client for /health and authenticated endpoints (CHAT-04, P0-5).
 */

const rawBaseUrl = (process.env.EXPO_PUBLIC_API_BASE_URL ?? '').trim();
export const apiBaseUrl = rawBaseUrl.replace(/\/+$/, '');
export const isBackendConfigured = apiBaseUrl.length > 0;

export interface HealthResponse {
  status: string;
  version: string;
}

export interface MeResponse {
  user_id: string;
  role: string;
}

export async function pingHealth(timeoutMs = 8000): Promise<HealthResponse> {
  if (!isBackendConfigured) {
    throw new Error('EXPO_PUBLIC_API_BASE_URL is not configured');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`${apiBaseUrl}/health`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`Health check failed (${resp.status})`);
    }
    return (await resp.json()) as HealthResponse;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchMe(accessToken: string): Promise<MeResponse> {
  if (!isBackendConfigured) {
    throw new Error('EXPO_PUBLIC_API_BASE_URL is not configured');
  }
  const resp = await fetch(`${apiBaseUrl}/v1/me`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });
  if (!resp.ok) {
    throw new Error(`Auth check failed (${resp.status})`);
  }
  return (await resp.json()) as MeResponse;
}
