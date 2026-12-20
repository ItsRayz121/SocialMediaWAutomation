export type ProviderId =
  | 'openai' | 'anthropic' | 'gemini' | 'groq' | 'mistral' | 'xai' | 'deepseek'
  | 'openrouter' | 'together' | 'fireworks' | 'cloudflare' | 'custom';

export type ProviderKind = 'openai' | 'anthropic' | 'gemini';
export type CostTier = 'free' | 'free_key' | 'paid';

export interface ProviderInfo {
  id: ProviderId;
  name: string;
  kind: ProviderKind;
  baseUrl?: string;
  cost: CostTier;
  freeNote?: string;
  keyUrl?: string;
  needsAccountId?: boolean;
  needsBaseUrl?: boolean;
}

export interface ProviderConfig {
  provider: ProviderId;
  apiKey: string;
  baseUrl?: string;
  accountId?: string;
}

export interface GenerateRequest {
  model: string;
  system?: string;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
}

export interface GenerateResult {
  text: string;
  usage?: { input: number; output: number };
}

export type ModelKind = 'text' | 'image' | 'other';

export interface ModelInfo {
  id: string;
  label: string;
  /** What the model makes. Missing means unknown (treated as text). */
  kind?: ModelKind;
  /** Best guess that it runs on the provider's free tier. Missing means unknown. */
  free?: boolean;
}

export class ProviderError extends Error {
  /** Set by runWithFallback: why each model in the chain failed, so callers can judge the cause per link. */
  failures?: { status: number; error: string }[];
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'ProviderError';
  }
}
