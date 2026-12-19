import { redact } from '../redact';
import { ProviderError } from './types';

const TIMEOUT_MS = 60_000;

export async function callJson(url: string, init: RequestInit, secret: string): Promise<any> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Network error';
    throw new ProviderError(0, redact(`Could not reach provider: ${msg}`, [secret]));
  }
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON body */
  }
  if (!res.ok) {
    const raw = data?.error?.message ?? data?.message ?? data?.errors?.[0]?.message ?? `HTTP ${res.status}`;
    throw new ProviderError(res.status, redact(String(raw).slice(0, 300), [secret]));
  }
  return data;
}
