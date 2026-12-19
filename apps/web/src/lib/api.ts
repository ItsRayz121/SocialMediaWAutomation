export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...rest,
    headers: { ...(json !== undefined ? { 'content-type': 'application/json' } : {}), ...rest.headers },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error ?? data?.message ?? 'Something went wrong.');
  return data as T;
}

export interface Me { user: { id: string; name: string; email: string }; workspace: { id: string; name: string } }
export type Cost = 'free' | 'free_key' | 'paid';
export interface Provider { id: string; name: string; kind: string; cost: Cost; freeNote?: string; keyUrl?: string; needsAccountId?: boolean; needsBaseUrl?: boolean }
export interface AiKey { id: string; provider: string; label: string; masked: string; baseUrl: string | null; accountId: string | null; createdAt: number; lastTestedAt: number | null; lastTestOk: boolean | null }
export interface ChainLink { keyId: string; model: string }

export interface CatalogParam { name: string; label: string; pattern: string; placeholder?: string; default?: string }
export interface CatalogSource {
  id: string; name: string; url: string; kind: 'rss' | 'api'; topics: string[]; lang: string; region?: string; cost: Cost;
  params?: CatalogParam[]; keyUrl?: string; note?: string; connected: boolean;
}
export interface MySource {
  id: string; label: string; title: string; url?: string; kind: 'rss' | 'sitemap' | 'api'; catalogId: string | null;
  include: string[]; exclude: string[]; enabled: boolean; masked?: string;
  health: { lastFetchedAt: number | null; ok: boolean | null; error: string | null };
}
export interface PreviewItem { title: string; url: string; summary: string; publishedAt?: number }
export interface Discovered { kind: 'rss' | 'sitemap'; url: string; title: string; items: PreviewItem[] }
export interface InboxItem {
  id: string; title: string; url: string; summary: string; imageUrl: string | null; author: string | null;
  publishedAt: number | null; sortAt: number; source: { id: string; label: string }; state: 'saved' | 'dismissed' | 'drafted' | null;
}
