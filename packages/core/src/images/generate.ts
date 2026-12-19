import { callJson } from '../ai/http';
import { openAiBaseUrl } from '../ai/openai-compatible';
import { PROVIDERS } from '../ai/providers';
import { ProviderError, type ProviderConfig, type ProviderId } from '../ai/types';
import { toPlainText } from '../sources/text';

export type Aspect = 'square' | 'landscape' | 'portrait';

/** Providers whose own API makes images with the user's key. */
export const IMAGE_PROVIDERS: ProviderId[] = ['openai', 'xai', 'together', 'cloudflare', 'gemini', 'custom'];

export function sniffImage(b: Uint8Array): 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 12 && String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP') return 'image/webp';
  if (b.length >= 6 && /^GIF8[79]a$/.test(String.fromCharCode(...b.slice(0, 6)))) return 'image/gif';
  return null;
}

function fromB64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const OPENAI_SIZE: Record<Aspect, string> = { square: '1024x1024', landscape: '1536x1024', portrait: '1024x1536' };
const DIMS: Record<Aspect, [number, number]> = { square: [1024, 1024], landscape: [1024, 768], portrait: [768, 1024] };
const GEMINI_RATIO: Record<Aspect, string> = { square: '1:1', landscape: '16:9', portrait: '3:4' };

export async function generateImage(cfg: ProviderConfig, req: { model: string; prompt: string; aspect: Aspect }): Promise<{ bytes: Uint8Array; mime: string }> {
  if (!IMAGE_PROVIDERS.includes(cfg.provider)) throw new ProviderError(400, `${PROVIDERS[cfg.provider].name} can't make images. Pick another key for the Image step.`);
  const json = { 'content-type': 'application/json' };
  let b64: string | undefined;
  if (cfg.provider === 'cloudflare') {
    if (!cfg.accountId || !/^[a-zA-Z0-9]+$/.test(cfg.accountId)) throw new ProviderError(400, 'Cloudflare account ID is required.');
    if (!/^@cf\/[\w./-]+$/.test(req.model)) throw new ProviderError(400, 'Use a Workers AI model like @cf/black-forest-labs/flux-1-schnell.');
    const data = await callJson(`https://api.cloudflare.com/client/v4/accounts/${cfg.accountId}/ai/run/${req.model}`, {
      method: 'POST', headers: { ...json, authorization: `Bearer ${cfg.apiKey}` }, body: JSON.stringify({ prompt: req.prompt, steps: 4 }),
    }, cfg.apiKey);
    b64 = data?.result?.image;
  } else if (cfg.provider === 'gemini') {
    const data = await callJson(`${PROVIDERS.gemini.baseUrl}/models/${encodeURIComponent(req.model)}:predict`, {
      method: 'POST', headers: { ...json, 'x-goog-api-key': cfg.apiKey },
      body: JSON.stringify({ instances: [{ prompt: req.prompt }], parameters: { sampleCount: 1, aspectRatio: GEMINI_RATIO[req.aspect] } }),
    }, cfg.apiKey);
    b64 = data?.predictions?.[0]?.bytesBase64Encoded;
  } else {
    const body: Record<string, unknown> = { model: req.model, prompt: req.prompt, n: 1 };
    if (cfg.provider === 'together') {
      const [w, h] = DIMS[req.aspect];
      Object.assign(body, { width: w, height: h, response_format: 'b64_json' });
    } else if (cfg.provider === 'openai' && req.model.startsWith('gpt-image')) {
      body.size = OPENAI_SIZE[req.aspect];
    } else {
      Object.assign(body, { size: req.aspect === 'square' ? '1024x1024' : req.aspect === 'landscape' ? '1792x1024' : '1024x1792', response_format: 'b64_json' });
      if (cfg.provider === 'xai') delete body.size;
    }
    const data = await callJson(`${openAiBaseUrl(cfg)}/images/generations`, {
      method: 'POST', headers: { ...json, authorization: `Bearer ${cfg.apiKey}` }, body: JSON.stringify(body),
    }, cfg.apiKey);
    b64 = data?.data?.[0]?.b64_json;
  }
  if (typeof b64 !== 'string' || !b64) throw new ProviderError(502, 'The provider returned no image.');
  const bytes = fromB64(b64);
  const mime = sniffImage(bytes);
  if (!mime) throw new ProviderError(502, 'The provider returned something that is not an image.');
  return { bytes, mime };
}

export interface ImagePrompt {
  id: string;
  name: string;
  prompt: string; // uses {subject}
  negative: string;
  aspect?: Aspect;
}

export function buildImagePrompt(p: ImagePrompt, subject: string): string {
  const s = toPlainText(subject).slice(0, 400);
  return `${p.prompt.replace(/\{subject\}/g, s)}\nAvoid: ${p.negative}`;
}
