import { anthropicGenerate, anthropicListModels } from './anthropic';
import { geminiGenerate, geminiListModels } from './gemini';
import { openAiGenerate, openAiListModels } from './openai-compatible';
import { PROVIDERS } from './providers';
import { ProviderError, type GenerateRequest, type GenerateResult, type ModelInfo, type ProviderConfig, type ProviderId } from './types';

export function listModels(cfg: ProviderConfig): Promise<ModelInfo[]> {
  const kind = PROVIDERS[cfg.provider].kind;
  if (kind === 'anthropic') return anthropicListModels(cfg);
  if (kind === 'gemini') return geminiListModels(cfg);
  return openAiListModels(cfg);
}

export function generateText(cfg: ProviderConfig, req: GenerateRequest): Promise<GenerateResult> {
  const kind = PROVIDERS[cfg.provider].kind;
  if (kind === 'anthropic') return anthropicGenerate(cfg, req);
  if (kind === 'gemini') return geminiGenerate(cfg, req);
  return openAiGenerate(cfg, req);
}

export interface ChainLink {
  cfg: ProviderConfig;
  model: string;
  /** Saved key id, echoed back in `used` so the caller can count usage per key. */
  keyId?: string;
  /** Replaces the provider call, e.g. the app's own Workers AI binding. `cfg` is then only a label. */
  run?: (req: GenerateRequest) => Promise<GenerateResult>;
  /** Shown instead of the provider id (e.g. 'quilark'). */
  label?: string;
}
export interface Failure {
  provider: ProviderId | string;
  model: string;
  status: number;
  error: string;
}

export async function runWithFallback(
  chain: ChainLink[],
  req: Omit<GenerateRequest, 'model'>,
): Promise<GenerateResult & { used: { provider: ProviderId | string; model: string; keyId?: string }; failures: Failure[] }> {
  if (chain.length === 0) throw new ProviderError(400, 'No model set for this step.');
  const failures: Failure[] = [];
  for (const link of chain) {
    try {
      const r = { ...req, model: link.model };
      const out = link.run ? await link.run(r) : await generateText(link.cfg, r);
      return { ...out, used: { provider: link.label ?? link.cfg.provider, model: link.model, ...(link.keyId && { keyId: link.keyId }) }, failures };
    } catch (e) {
      const status = e instanceof ProviderError ? e.status : 0;
      const error = e instanceof Error ? e.message : 'Unknown error';
      failures.push({ provider: link.label ?? link.cfg.provider, model: link.model, status, error });
    }
  }
  const summary = failures.map((f) => `${f.provider}/${f.model}: ${f.error}`).join('; ');
  const err = new ProviderError(502, `All models failed. ${summary}`);
  err.failures = failures.map((f) => ({ status: f.status, error: f.error }));
  throw err;
}
