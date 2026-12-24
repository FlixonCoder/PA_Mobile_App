/**
 * Backend FastAPI client for /health and authenticated endpoints (CHAT-04, P0-5).
 */

import { supabase } from '@/api/supabase';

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

async function post<T>(path: string, body: BodyInit, type: string, failure: string): Promise<T> {
  if (!isBackendConfigured) throw new Error('The backend is not connected.');
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw new Error('Sign in again.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90000);
  try {
    const response = await fetch(apiBaseUrl + path, {
      method: 'POST', body, signal: controller.signal,
      headers: { Authorization: 'Bearer ' + data.session.access_token, 'Content-Type': type },
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result) throw new Error(result?.error?.message || failure);
    return result as T;
  } catch (e) {
    if (controller.signal.aborted) throw new Error('The server took too long. Try again.');
    throw e;
  } finally { clearTimeout(timer); }
}

export const postJson = <T>(path: string, body: unknown, failure: string) =>
  post<T>(path, JSON.stringify(body), 'application/json', failure);

export const postBytes = <T>(path: string, body: ArrayBuffer, type: string, failure: string) =>
  post<T>(path, body, type, failure);
