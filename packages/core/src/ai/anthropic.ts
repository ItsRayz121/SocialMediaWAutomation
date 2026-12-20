import { callJson } from './http';
import type { GenerateRequest, GenerateResult, ModelInfo, ProviderConfig } from './types';

const BASE = 'https://api.anthropic.com/v1';
const headers = (cfg: ProviderConfig) => ({ 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' });

export async function anthropicListModels(cfg: ProviderConfig): Promise<ModelInfo[]> {
  const data = await callJson(`${BASE}/models?limit=100`, { headers: headers(cfg) }, cfg.apiKey);
  return (data?.data ?? []).map((m: any) => ({ id: String(m.id), label: String(m.display_name ?? m.id), kind: 'text' as const }));
}

export async function anthropicGenerate(cfg: ProviderConfig, req: GenerateRequest): Promise<GenerateResult> {
  const body: Record<string, unknown> = {
    model: req.model,
    max_tokens: req.maxTokens ?? 1024,
    messages: [{ role: 'user', content: req.prompt }],
  };
  if (req.system) body.system = req.system;
  if (req.temperature !== undefined) body.temperature = req.temperature;
  const data = await callJson(`${BASE}/messages`, { method: 'POST', headers: headers(cfg), body: JSON.stringify(body) }, cfg.apiKey);
  const text = (data?.content ?? []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
  const u = data?.usage;
  return u ? { text, usage: { input: u.input_tokens ?? 0, output: u.output_tokens ?? 0 } } : { text };
}
