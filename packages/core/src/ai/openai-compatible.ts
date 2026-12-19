import { assertPublicUrl } from '../net';
import { callJson } from './http';
import { PROVIDERS } from './providers';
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
    const url = `https://api.cloudflare.com/client/v4/accounts/${cfg.accountId}/ai/models/search?task=Text%20Generation`;
    const data = await callJson(url, { headers: auth(cfg) }, cfg.apiKey);
    return (data?.result ?? []).map((m: any) => ({ id: String(m.name), label: String(m.name) }));
  }
  const data = await callJson(`${base}/models`, { headers: auth(cfg) }, cfg.apiKey);
  return (data?.data ?? []).map((m: any) => ({ id: String(m.id), label: String(m.name ?? m.id) }));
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
