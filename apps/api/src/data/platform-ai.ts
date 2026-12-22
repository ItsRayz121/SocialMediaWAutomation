import { ProviderError, sniffImage, type GenerateRequest, type GenerateResult } from '@autopilot/core';
import type { Env } from '../env';
import { allow, refund } from './rate-limit';
import { getSwitch } from './admin';
import { limitsOf, PLANS } from './plan';

/**
 * The built-in free model: the Worker's own Workers AI binding, so new users can draft without any key.
 *
 * Budget (Cloudflare docs, checked 2026-12-20): the Workers Free plan includes 10,000 Neurons a day per account and
 * further calls fail with an error; nothing is billed. Gemma 4 26B costs 9,091 Neurons per M input and 27,273 per M
 * output tokens. It reasons before answering (a one-line reply used 375 output tokens in production), so a draft
 * (~1,500 in, ~1,000 out) is ~41 Neurons: roughly 240 drafts a day across all users.
 * FLUX.1 schnell at 1024², 4 steps is ~58 Neurons: roughly 170 images a day. The per-workspace caps below stop one
 * workspace from using the shared allowance up. Only the models listed here can be picked, so no one can choose an
 * expensive model on the shared account.
 */
export const PLATFORM_KEY = 'quilark';
export const PLATFORM_TEXT = [
  { id: '@cf/google/gemma-4-26b-a4b-it', label: 'Gemma 4 26B', kind: 'text' as const, free: true },
  { id: '@cf/meta/llama-3.1-8b-instruct-fp8-fast', label: 'Llama 3.1 8B (fast)', kind: 'text' as const, free: true },
];
export const PLATFORM_IMAGE = [
  { id: '@cf/black-forest-labs/flux-1-schnell', label: 'FLUX.1 schnell', kind: 'image' as const, free: true },
];
/** The Free plan's daily allowance; a workspace's own plan can raise it (data/plan.ts). */
export const PLATFORM_LIMITS = { text: PLANS.free.freeText, image: PLANS.free.freeImage };
export async function platformLimits(env: Env, ws: string) {
  const l = await limitsOf(env, ws);
  return { text: l.freeText, image: l.freeImage };
}
/** In every "daily free limit used" message, so callers can tell it apart from a real failure. */
export const FREE_CAP_MARK = 'They reset at 00:00 UTC';
const BUSY_MARK = 'The free model is busy';
const PAUSED_MARK = 'The free model is paused';
/** True for the free model's own limits (daily cap, shared allowance used, paused by the admin): not a broken setup. */
export const isFreeLimit = (message: string) => [FREE_CAP_MARK, BUSY_MARK, PAUSED_MARK].some((m) => message.includes(m));
const DAY = 86_400_000; // fixed windows start at 00:00 UTC, when Cloudflare's allowance resets too

export const platformReady = (env: Env) => Boolean(env.AI);
/** Bound and not paused by the admin (Admin › Switches). One small D1 read. */
export const platformOn = async (env: Env) => Boolean(env.AI) && !(await getSwitch(env, 'free_ai_paused'));
const paused = () => new ProviderError(503, `${PAUSED_MARK} right now. Add your own key in AI keys.`);
// Gemma 4 thinks before it answers, and those tokens count toward max_tokens: on long prompts it used them all and
// returned nothing, which paused rules. With thinking off (measured live 2026-12-22) a post took 66 tokens instead
// of 582, about 5 Neurons instead of 19.
const NO_THINKING = { chat_template_kwargs: { enable_thinking: false } };
export const platformModels = (step: 'text' | 'image') => (step === 'image' ? PLATFORM_IMAGE : PLATFORM_TEXT);
export const isPlatformModel = (step: 'text' | 'image', model: string) => platformModels(step).some((m) => m.id === model);

/** Today's count without adding to it. */
export async function platformUsedToday(env: Env, ws: string): Promise<{ text: number; image: number }> {
  const start = Date.now() - (Date.now() % DAY);
  const lim = await platformLimits(env, ws);
  const { results } = await env.DB.prepare('SELECT bucket, count FROM rate_limit WHERE bucket IN (?, ?) AND window_start = ?')
    .bind(`pf:text:${ws}`, `pf:img:${ws}`, start).all<{ bucket: string; count: number }>();
  const get = (b: string) => Math.min(results.find((r) => r.bucket === b)?.count ?? 0, b.includes(':img:') ? lim.image : lim.text);
  return { text: get(`pf:text:${ws}`), image: get(`pf:img:${ws}`) };
}

const busy = () => new ProviderError(503, `${BUSY_MARK} or has used today’s allowance. Try again later, or add your own key in AI keys.`);

/** Per-chain cache of the pause switch and plan, so a cron run drafting several platforms reads them once. */
export type PlatformMemo = { paused?: boolean; textCap?: number };

export async function platformText(env: Env, ws: string, req: GenerateRequest, memo: PlatformMemo = {}): Promise<GenerateResult> {
  if (!env.AI) throw new ProviderError(400, 'The free model isn’t available here.');
  if (!isPlatformModel('text', req.model)) throw new ProviderError(400, 'Pick one of the free models.');
  memo.paused ??= await getSwitch(env, 'free_ai_paused');
  if (memo.paused) throw paused();
  memo.textCap ??= (await platformLimits(env, ws)).text;
  const textCap = memo.textCap;
  if (!(await allow(env, `pf:text:${ws}`, textCap, DAY))) {
    throw new ProviderError(429, `You’ve used today’s ${textCap} free drafts. They reset at 00:00 UTC, or add your own key in AI keys.`);
  }
  const messages = [...(req.system ? [{ role: 'system', content: req.system }] : []), { role: 'user', content: req.prompt }];
  const ask = (model: string) => env.AI!.run(model, {
    messages, max_tokens: Math.min(req.maxTokens ?? 1200, 2500), ...(req.temperature !== undefined && { temperature: req.temperature }),
    ...(model.includes('gemma-4') && NO_THINKING),
  } as any);
  // Newer models answer in chat-completions shape, older ones as { response }.
  const textOf = (r: any) => String(r?.choices?.[0]?.message?.content ?? r?.response ?? '').trim();
  let r: any;
  let text = '';
  try {
    r = await ask(req.model);
    text = textOf(r);
    // An empty answer once: the other free model, still one draft.
    if (!text) {
      r = await ask(PLATFORM_TEXT.find((m) => m.id !== req.model)!.id);
      text = textOf(r);
    }
  } catch { /* refused (allowance used, busy): handled below */ }
  if (!text) {
    // Not the user's fault, so it doesn't use up their drafts, and "busy" never counts toward pausing a rule.
    await refund(env, `pf:text:${ws}`, DAY);
    throw busy();
  }
  const u = r?.usage;
  return u ? { text, usage: { input: Number(u.prompt_tokens) || 0, output: Number(u.completion_tokens) || 0 } } : { text };
}

export async function platformImage(env: Env, ws: string, model: string, prompt: string): Promise<{ bytes: Uint8Array; mime: string }> {
  if (!env.AI) throw new ProviderError(400, 'The free model isn’t available here.');
  if (!isPlatformModel('image', model)) throw new ProviderError(400, 'Pick the free image model.');
  if (await getSwitch(env, 'free_ai_paused')) throw paused();
  const { image: imageCap } = await platformLimits(env, ws);
  if (!(await allow(env, `pf:img:${ws}`, imageCap, DAY))) {
    throw new ProviderError(429, `You’ve used today’s ${imageCap} free images. They reset at 00:00 UTC, or add your own key in AI keys.`);
  }
  let r: any;
  try {
    r = await env.AI.run(model, { prompt: prompt.slice(0, 2048), steps: 4 });
  } catch {
    await refund(env, `pf:img:${ws}`, DAY);
    throw busy();
  }
  const b64 = typeof r?.image === 'string' ? r.image : '';
  if (!b64) throw new ProviderError(502, 'The free model returned no image.');
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const mime = sniffImage(bytes);
  if (!mime) throw new ProviderError(502, 'The free model returned something that is not an image.');
  return { bytes, mime };
}
