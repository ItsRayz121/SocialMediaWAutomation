import type { ProviderId, ProviderInfo } from './types';

// Free-tier notes are approximate and change often: the UI links to each provider's own page.
export const PROVIDERS: Record<ProviderId, ProviderInfo> = {
  openai: { id: 'openai', name: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.com/v1', cost: 'paid', keyUrl: 'https://platform.openai.com/api-keys' },
  anthropic: { id: 'anthropic', name: 'Anthropic', kind: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', cost: 'paid', keyUrl: 'https://console.anthropic.com/settings/keys' },
  gemini: { id: 'gemini', name: 'Google Gemini', kind: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', cost: 'free_key', freeNote: 'Free tier with daily limits. Google may use free-tier data to improve its products.', keyUrl: 'https://aistudio.google.com/apikey' },
  groq: { id: 'groq', name: 'Groq', kind: 'openai', baseUrl: 'https://api.groq.com/openai/v1', cost: 'free_key', freeNote: 'Free tier with per-model daily limits.', keyUrl: 'https://console.groq.com/keys' },
  mistral: { id: 'mistral', name: 'Mistral', kind: 'openai', baseUrl: 'https://api.mistral.ai/v1', cost: 'free_key', freeNote: 'Free experiment plan with rate limits.', keyUrl: 'https://console.mistral.ai/api-keys' },
  xai: { id: 'xai', name: 'xAI', kind: 'openai', baseUrl: 'https://api.x.ai/v1', cost: 'paid', keyUrl: 'https://console.x.ai' },
  deepseek: { id: 'deepseek', name: 'DeepSeek', kind: 'openai', baseUrl: 'https://api.deepseek.com/v1', cost: 'paid', keyUrl: 'https://platform.deepseek.com/api_keys' },
  openrouter: { id: 'openrouter', name: 'OpenRouter', kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1', cost: 'free_key', freeNote: 'Models ending in :free cost nothing, with a small daily cap.', keyUrl: 'https://openrouter.ai/keys' },
  together: { id: 'together', name: 'Together AI', kind: 'openai', baseUrl: 'https://api.together.xyz/v1', cost: 'paid', keyUrl: 'https://api.together.ai/settings/api-keys' },
  fireworks: { id: 'fireworks', name: 'Fireworks', kind: 'openai', baseUrl: 'https://api.fireworks.ai/inference/v1', cost: 'paid', keyUrl: 'https://fireworks.ai/account/api-keys' },
  cloudflare: { id: 'cloudflare', name: 'Cloudflare Workers AI', kind: 'openai', cost: 'free_key', freeNote: 'Daily free allowance on your own Cloudflare account.', keyUrl: 'https://dash.cloudflare.com/profile/api-tokens', needsAccountId: true },
  custom: { id: 'custom', name: 'Custom (OpenAI-compatible)', kind: 'openai', cost: 'paid', needsBaseUrl: true },
};
