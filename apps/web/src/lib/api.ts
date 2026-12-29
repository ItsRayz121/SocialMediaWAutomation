export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** Fired when a call says the session has ended (lib/session.tsx listens). */
export const SESSION_LOST = 'quilark:session-lost';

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
  if (res.status === 401 && path !== '/api/me' && !path.startsWith('/api/auth/')) window.dispatchEvent(new Event(SESSION_LOST));
  if (!res.ok) throw new ApiError(res.status, data?.error ?? data?.message ?? 'Something went wrong.');
  return data as T;
}

export interface Me { user: { id: string; name: string; /** null: the account started in Telegram and has no email yet. */ email: string | null; emailVerified?: boolean; telegramId?: string | null }; workspace: { id: string; name: string; plan?: 'free' | 'pro' }; isAdmin?: boolean; emailOn?: boolean }
export interface PublicConfig { email: boolean; signupsOpen: boolean; bot?: string | null }
export type Cost = 'free' | 'free_key' | 'paid';
export interface Provider { id: string; name: string; kind: string; cost: Cost; freeNote?: string; keyUrl?: string; needsAccountId?: boolean; needsBaseUrl?: boolean }
export interface AiUsage { calls: number; input: number; output: number }
export interface AiKey { id: string; provider: string; label: string; masked: string; baseUrl: string | null; accountId: string | null; createdAt: number; lastTestedAt: number | null; lastTestOk: boolean | null; usage?: AiUsage | null }
export interface PlatformModel { id: string; label: string; free?: boolean }
export interface PlatformAi { available: boolean; text: PlatformModel[]; image: PlatformModel[]; limits: { text: number; image: number }; used: { text: number; image: number } }
export interface ChainLink { keyId: string; model: string }

export interface CatalogParam { name: string; label: string; pattern: string; placeholder?: string; default?: string }
export interface CatalogSource {
  id: string; name: string; url: string; kind: 'rss' | 'api'; topics: string[]; lang: string; region?: string; cost: Cost;
  params?: CatalogParam[]; keyUrl?: string; note?: string; connected: boolean;
}
export interface MySource {
  id: string; label: string; title: string; url?: string; kind: 'rss' | 'sitemap' | 'api'; catalogId: string | null;
  api?: string; include: string[]; exclude: string[]; enabled: boolean; masked?: string;
  /** X alerts Quilark the moment this account posts. Only in the list of sources. */
  instant?: boolean;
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
export interface Voice { id: string; name: string; card: string; examples: string[]; createdAt: number }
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
export interface SiteImages { url: string; site: string; title: string; images: { url: string; kind: 'main' | 'page' | 'logo'; alt: string }[] }
export interface ImageStyle { id: string; name: string; prompt: string; negative: string; aspect?: 'square' | 'landscape' | 'portrait' }
export interface ImageProviders { stock: { id: string; name: string; terms: string }[]; ai: boolean; prompts: ImageStyle[] }
export type ChannelKind = 'telegram' | 'discord' | 'slack' | 'bluesky' | 'mastodon' | 'x' | 'webhook' | 'postiz' | 'whatsapp'
  | 'xoauth' | 'linkedin' | 'facebook' | 'instagram' | 'threads' | 'reddit' | 'pinterest' | 'tiktok';
export interface ChannelField { name: string; label: string; secret?: boolean; optional?: boolean; placeholder?: string; help?: string }
export interface ChannelKindInfo {
  id: ChannelKind; name: string; platform: PlatformId | null; images: 'bytes' | 'url' | 'public' | 'none'; needsImage?: boolean; auth?: 'oauth'; fields: ChannelField[];
}
export interface OAuthPlatformInfo {
  id: ChannelKind; name: string; console: string; setup: string; redirectUri: string;
  target: { name: string; label: string; placeholder: string } | null; app: { clientId: string; masked: string } | null;
  /** Quilark's own app is on for this network: the user can sign in without an app of their own. */
  shared?: boolean;
}
export interface OAuthGrant { id: string; platform: ChannelKind; name: string; accounts: { id: string; name: string }[]; target: OAuthPlatformInfo['target'] }
export interface Channel {
  id: string; kind: ChannelKind; label: string; account: string; config: Record<string, string>; masked: string;
  platform: PlatformId; lastOkAt: number | null; lastError: string | null; createdAt: number; tokenExpiresAt: number | null;
}
export interface QueuedPost {
  id: string; draftId: string; channelId: string; platform: PlatformId; text: string; scheduledAt: number;
  status: 'queued' | 'sending' | 'sent' | 'failed' | 'canceled'; attempts: number; resultUrl: string | null; error: string | null;
  updatedAt: number; channelLabel?: string; channelKind?: ChannelKind; draftTitle?: string;
}
export interface Rule {
  id: string; name: string; enabled: boolean; sourceIds: string[]; include: string[]; exclude: string[]; promptId: string;
  channelIds: string[]; mode: 'approve' | 'auto'; dailyCap: number; instant: boolean; quiet: { start: number; end: number } | null; tz: string;
  maxSlop: number; unslop: boolean; image: boolean; imageFrom: 'ai' | 'site'; voiceId: string | null; pausedReason: string | null; createdAt: number;
  /** When it can write its next story; null = as soon as one matches. Only in the list of rules. */
  nextAt?: number | null;
}
export interface AutomationRun {
  id: string; ruleId: string; ruleName?: string; itemTitle: string; draftId: string | null;
  status: 'pending' | 'drafting' | 'awaiting' | 'queued' | 'skipped' | 'capped' | 'failed'; reason: string | null; slop: number | null;
  regen: number; createdAt: number; updatedAt: number;
}
export interface FlowStory { id: string; title: string; url: string; source: string; at: number; note: string; taken: boolean }
export interface FlowRun {
  id: string; title: string; status: AutomationRun['status']; reason: string | null; slop: number | null; draftId: string | null; at: number; hasImage: boolean;
  posts: { id: string; status: 'queued' | 'sending' | 'sent' | 'failed'; channelId: string; channel: string; platform: PlatformId; text: string; image: string | null; url: string | null; error: string | null; at: number }[];
}
/** One rule's pipeline right now (the last 24 hours). */
export interface FlowLive {
  rule: Rule; checkedAt: number | null; counts: { stories: number; matched: number; missed: number };
  /** Stories per connected source. */
  bySource: Record<string, number>;
  stories: FlowStory[]; matched: FlowStory[]; missed: FlowStory[]; hints: string[]; draftedToday: number; runs: FlowRun[];
}
export interface TelegramStatus { ready: boolean; signIn?: boolean; bot: string | null; linked: { username: string | null; linkedAt: number; blocked?: boolean } | null }
