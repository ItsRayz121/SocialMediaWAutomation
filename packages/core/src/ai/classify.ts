import type { ModelInfo, ModelKind, ProviderId } from './types';

// Sorting a provider's model list into what can write, what can draw, and the rest (embeddings, speech,
// moderation…). Most providers don't say what a model does, so names decide; OpenRouter, Together and Gemini
// say it outright and those fields win.

const IMAGE_RE = /(dall-e|gpt-image|imagen|flux|stable-diffusion|sdxl|sd3|grok-[\w.-]*image|image-gen|ideogram|recraft|seedream|hidream|playground-v|lucid-origin|phoenix-1)/i;
const OTHER_RE = /(embed|whisper|tts|transcri|audio|speech|moderation|rerank|guard|realtime|ocr|davinci|babbage|clip|bge-|e5-|distilbert|resnet|m2m100|indictrans|nova-3|melotron|aqa|-live|search-preview|computer-use|codex-mini)/i;

export function kindFromName(id: string): ModelKind {
  if (IMAGE_RE.test(id)) return 'image';
  if (OTHER_RE.test(id)) return 'other';
  return 'text';
}

// Workers AI models the Workers Free plan refuses (403, error 5035). Cloudflare changelog 2026-07-28.
const CF_PAID_ONLY = new Set(['@cf/moonshotai/kimi-k2.6', '@cf/moonshotai/kimi-k2.7-code', '@cf/zai-org/glm-5.2']);

/**
 * Best guess at whether a model runs on the provider's free tier. `undefined` means "can't tell".
 * Free tiers change often; the UI says these marks are a guide, not a promise.
 */
export function freeGuess(provider: ProviderId, id: string): boolean | undefined {
  switch (provider) {
    case 'openrouter': return id.endsWith(':free') ? true : undefined; // pricing, when present, decides first
    case 'groq': return true; // the free plan covers every model, with per-model limits
    case 'mistral': return true; // the Experiment plan is free across models, rate-limited
    case 'cloudflare': return !CF_PAID_ONLY.has(id);
    case 'gemini': return /flash|gemma/i.test(id) && !/image|preview-tts/i.test(id) ? true : undefined;
    default: return undefined;
  }
}

/** Raw entry from an OpenAI-style /models list, normalised. */
export function fromOpenAiEntry(provider: ProviderId, m: any): ModelInfo {
  const id = String(m?.id ?? m?.name ?? '');
  const label = String(m?.display_name ?? m?.name ?? id);
  let kind: ModelKind = kindFromName(id);
  // OpenRouter: architecture.output_modalities ['text'] | ['image'] | ['text','image']
  const outMods: unknown = m?.architecture?.output_modalities;
  if (Array.isArray(outMods)) {
    // The provider says what comes out, so it beats the name guess (e.g. "gpt-4o-search-preview" writes text).
    if (outMods.includes('image')) kind = 'image';
    else if (outMods.includes('text')) kind = 'text';
    else kind = 'other';
  }
  // Together: type 'chat' | 'language' | 'image' | 'embedding' | 'moderation' | 'rerank' | 'audio' …
  if (typeof m?.type === 'string') kind = m.type === 'image' ? 'image' : m.type === 'chat' || m.type === 'language' || m.type === 'code' ? 'text' : 'other';
  let free = freeGuess(provider, id);
  const p = m?.pricing;
  if (p && typeof p === 'object' && 'prompt' in p && 'completion' in p) {
    const zero = (v: unknown) => v !== undefined && Number(v) === 0;
    free = zero(p.prompt) && zero(p.completion) && (p.request === undefined || zero(p.request)) ? true : provider === 'openrouter' ? false : free;
  }
  return { id, label, kind, ...(free !== undefined && { free }) };
}

export type StepKind = 'text' | 'image';

/** Models that fit a step, free ones first, then by name. Unknown kinds stay visible for text (some lists say nothing). */
export function modelsForStep(models: ModelInfo[], step: StepKind): ModelInfo[] {
  return models
    .filter((m) => (step === 'image' ? m.kind === 'image' : m.kind !== 'image' && m.kind !== 'other'))
    .sort((a, b) => Number(!!b.free) - Number(!!a.free) || a.id.localeCompare(b.id));
}
