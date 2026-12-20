import { assertPublicUrl } from '../net';
import { callJson } from './http';
import { PROVIDERS } from './providers';
import { freeGuess, fromOpenAiEntry } from './classify';
import type { GenerateRequest, GenerateResult, ModelInfo, ProviderConfig } from './types';

export function openAiBaseUrl(cfg: ProviderConfig): string {
  if (cfg.provider === 'cloudflare') {
    if (!cfg.accountId || !/^[a-zA-Z0-9]+$/.test(cfg.accountId)) throw new Error('Cloudflare account ID is required.');
    return `https://api.cloudflare.com/client/v4/accounts/${cfg.accountId}/ai/v1`;
  }
  if (cfg.provider === 'custom') {
    if (!cfg.baseUrl) throw new Error('Base URL is required.');
    assertPublicUrl(cfg.baseUrl);
    return cfg.baseUrl.replace(/\/+$/, '');
  }
  return PROVIDERS[cfg.provider].baseUrl!;
}

const auth = (cfg: ProviderConfig) => ({ authorization: `Bearer ${cfg.apiKey}`, 'content-type': 'application/json' });

export async function openAiListModels(cfg: ProviderConfig): Promise<ModelInfo[]> {
  const base = openAiBaseUrl(cfg);
  if (cfg.provider === 'cloudflare') {
    const search = (task: string) => callJson(`https://api.cloudflare.com/client/v4/accounts/${cfg.accountId}/ai/models/search?task=${encodeURIComponent(task)}`, { headers: auth(cfg) }, cfg.apiKey);
    const [text, image] = await Promise.all([search('Text Generation'), search('Text-to-Image').catch(() => null)]);
    const pick = (data: any, kind: 'text' | 'image'): ModelInfo[] => (data?.result ?? []).map((m: any) => {
      const id = String(m.name);
      return { id, label: id, kind, free: freeGuess('cloudflare', id) ?? false };
    });
    return [...pick(text, 'text'), ...pick(image, 'image')];
  }
  const data = await callJson(`${base}/models`, { headers: auth(cfg) }, cfg.apiKey);
  // Together returns a bare array; everyone else wraps it in { data }.
  const list: any[] = Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : [];
  return list.map((m) => fromOpenAiEntry(cfg.provider, m)).filter((m) => m.id);
}

export async function openAiGenerate(cfg: ProviderConfig, req: GenerateRequest): Promise<GenerateResult> {
  const base = openAiBaseUrl(cfg);
  const messages = [
    ...(req.system ? [{ role: 'system', content: req.system }] : []),
    { role: 'user', content: req.prompt },
  ];
  const body: Record<string, unknown> = { model: req.model, messages };
  if (req.maxTokens) body[cfg.provider === 'openai' ? 'max_completion_tokens' : 'max_tokens'] = req.maxTokens;
  if (req.temperature !== undefined) body.temperature = req.temperature;
  const data = await callJson(`${base}/chat/completions`, { method: 'POST', headers: auth(cfg), body: JSON.stringify(body) }, cfg.apiKey);
  const text = String(data?.choices?.[0]?.message?.content ?? '');
  const u = data?.usage;
  return u ? { text, usage: { input: u.prompt_tokens ?? 0, output: u.completion_tokens ?? 0 } } : { text };
}

/**
 * OpenRouter says whether a key has never bought credits (`is_free_tier`). Such keys can only use `:free` models.
 * Returns undefined for other providers or when the check fails.
 */
export async function keyFreeTier(cfg: ProviderConfig): Promise<boolean | undefined> {
  if (cfg.provider !== 'openrouter') return undefined;
  try {
    const data = await callJson(`${PROVIDERS.openrouter.baseUrl}/key`, { headers: auth(cfg) }, cfg.apiKey);
    return typeof data?.data?.is_free_tier === 'boolean' ? data.data.is_free_tier : undefined;
  } catch {
    return undefined;
  }
}
