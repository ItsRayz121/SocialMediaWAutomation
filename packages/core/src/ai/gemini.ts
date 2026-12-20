import { callJson } from './http';
import { freeGuess } from './classify';
import type { GenerateRequest, GenerateResult, ModelInfo, ProviderConfig } from './types';

const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const headers = (cfg: ProviderConfig) => ({ 'x-goog-api-key': cfg.apiKey, 'content-type': 'application/json' });

export async function geminiListModels(cfg: ProviderConfig): Promise<ModelInfo[]> {
  const data = await callJson(`${BASE}/models?pageSize=200`, { headers: headers(cfg) }, cfg.apiKey);
  const out: ModelInfo[] = [];
  for (const m of data?.models ?? []) {
    const id = String(m.name).replace(/^models\//, '');
    const methods: string[] = m.supportedGenerationMethods ?? [];
    const label = String(m.displayName ?? id);
    // Images go through Imagen's :predict (see images/generate.ts); text through generateContent.
    if (methods.includes('predict') && /imagen/i.test(id)) out.push({ id, label, kind: 'image' });
    else if (methods.includes('generateContent')) {
      const kind = /image|tts|audio|live|embedding|aqa|robotics|computer-use/i.test(id) ? 'other' : 'text';
      const free = freeGuess('gemini', id);
      out.push({ id, label, kind, ...(free !== undefined && { free }) });
    }
  }
  return out;
}

export async function geminiGenerate(cfg: ProviderConfig, req: GenerateRequest): Promise<GenerateResult> {
  if (!/^[\w.\-]+$/.test(req.model)) throw new Error('Invalid model name.');
  const body: Record<string, unknown> = { contents: [{ role: 'user', parts: [{ text: req.prompt }] }] };
  if (req.system) body.systemInstruction = { parts: [{ text: req.system }] };
  const gen: Record<string, number> = {};
  if (req.maxTokens) gen.maxOutputTokens = req.maxTokens;
  if (req.temperature !== undefined) gen.temperature = req.temperature;
  if (Object.keys(gen).length) body.generationConfig = gen;
  const data = await callJson(`${BASE}/models/${req.model}:generateContent`, { method: 'POST', headers: headers(cfg), body: JSON.stringify(body) }, cfg.apiKey);
  const text = (data?.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? '').join('');
  const u = data?.usageMetadata;
  return u ? { text, usage: { input: u.promptTokenCount ?? 0, output: u.candidatesTokenCount ?? 0 } } : { text };
}
