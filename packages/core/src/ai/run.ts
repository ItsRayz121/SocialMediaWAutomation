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
}
export interface Failure {
  provider: ProviderId;
  model: string;
  status: number;
  error: string;
}

export async function runWithFallback(
  chain: ChainLink[],
  req: Omit<GenerateRequest, 'model'>,
): Promise<GenerateResult & { used: { provider: ProviderId; model: string }; failures: Failure[] }> {
  if (chain.length === 0) throw new ProviderError(400, 'No model set for this step.');
  const failures: Failure[] = [];
  for (const link of chain) {
    try {
      const out = await generateText(link.cfg, { ...req, model: link.model });
      return { ...out, used: { provider: link.cfg.provider, model: link.model }, failures };
    } catch (e) {
      const status = e instanceof ProviderError ? e.status : 0;
      const error = e instanceof Error ? e.message : 'Unknown error';
      failures.push({ provider: link.cfg.provider, model: link.model, status, error });
    }
  }
  const summary = failures.map((f) => `${f.provider}/${f.model}: ${f.error}`).join('; ');
  throw new ProviderError(502, `All models failed. ${summary}`);
}
