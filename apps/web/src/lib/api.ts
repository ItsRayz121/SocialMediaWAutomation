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

export type PlatformId = 'x' | 'threads' | 'bluesky' | 'mastodon' | 'linkedin' | 'facebook' | 'instagram' | 'telegram'
  | 'discord' | 'slack' | 'reddit' | 'youtube' | 'tiktok' | 'pinterest' | 'whatsapp' | 'webhook';
export interface Prompt { id: string; name: string; goal: string; platforms: (PlatformId | 'any')[]; system: string; template: string; builtIn?: boolean; baseId?: string | null }
export interface Style { houseStyle: string; banned: string[]; tone: string; audience: string }
export interface Draft {
  id: string; itemId: string | null; title: string; sourceTitle: string | null; sourceUrl: string | null; sourceSummary: string | null;
  promptId: string | null; platforms: PlatformId[]; variants: Partial<Record<PlatformId, string>>; notes: string; revision: number;
  status: string; createdAt: number; updatedAt: number; media: string[];
}
export interface DraftSummary { id: string; title: string; platforms: PlatformId[]; status: string; updatedAt: number; preview: string }
export interface Media {
  id: string; kind: 'stock' | 'upload' | 'card' | 'ai'; mime: string; size: number; alt: string; provider: string | null;
  attribution: string; licenseUrl: string | null; sourceUrl: string | null; url: string; thumb: string; createdAt: number;
}
export interface StockImage {
  provider: string; id: string; title: string; thumb: string; full: string; width?: number; height?: number; creator?: string;
  creatorUrl?: string; license: string; licenseUrl?: string; sourceUrl?: string; attributionRequired: boolean; downloadLocation?: string;
}
export interface ImageStyle { id: string; name: string; prompt: string; negative: string; aspect?: 'square' | 'landscape' | 'portrait' }
export interface ImageProviders { stock: { id: string; name: string; terms: string }[]; ai: boolean; prompts: ImageStyle[] }
export type ChannelKind = 'telegram' | 'discord' | 'slack' | 'bluesky' | 'mastodon' | 'x' | 'webhook' | 'postiz';
export interface ChannelField { name: string; label: string; secret?: boolean; optional?: boolean; placeholder?: string; help?: string }
export interface ChannelKindInfo { id: ChannelKind; name: string; platform: PlatformId | null; images: 'bytes' | 'url' | 'none'; fields: ChannelField[] }
export interface Channel {
  id: string; kind: ChannelKind; label: string; account: string; config: Record<string, string>; masked: string;
  platform: PlatformId; lastOkAt: number | null; lastError: string | null; createdAt: number;
}
export interface QueuedPost {
  id: string; draftId: string; channelId: string; platform: PlatformId; text: string; scheduledAt: number;
  status: 'queued' | 'sending' | 'sent' | 'failed' | 'canceled'; attempts: number; resultUrl: string | null; error: string | null;
  updatedAt: number; channelLabel?: string; channelKind?: ChannelKind; draftTitle?: string;
}
