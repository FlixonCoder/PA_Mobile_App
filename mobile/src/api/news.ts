import { apiBaseUrl, isBackendConfigured } from '@/api/backend';
import type { SearchSource } from '@/types/db';

export interface NewsRefreshResult {
  status: string;
  sources_checked?: number;
  ingested: number;
  disabled?: string[];
}

export interface WebSearchResult {
  query: string;
  digest: string;
  sources: SearchSource[];
  partial?: boolean;
  cached?: boolean;
  error?: string;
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

export async function triggerNewsRefresh(accessToken: string): Promise<NewsRefreshResult> {
  if (!isBackendConfigured) {
    throw new Error('Backend URL not configured');
  }
  const resp = await fetch(`${apiBaseUrl}/v1/news/refresh`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
  });
  if (!resp.ok) {
    throw await parseError(resp, 'News refresh failed');
  }
  return (await resp.json()) as NewsRefreshResult;
}

export async function runWebSearch(
  accessToken: string,
  query: string,
): Promise<WebSearchResult> {
  if (!isBackendConfigured) {
    throw new Error('Backend URL not configured');
  }
  const resp = await fetch(`${apiBaseUrl}/v1/search`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query, max_results: 3 }),
  });
  if (!resp.ok) {
    throw await parseError(resp, 'Web search failed');
  }
  return (await resp.json()) as WebSearchResult;
}
